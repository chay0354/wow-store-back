// Admin panel API. Login with ADMIN_PASSWORD, then send `Authorization: Bearer <token>`.
import { Router } from 'express';
import { deleteCoupon, insertCoupon, loadAll, payCoupon, updateCoupon, updateOrderStatus } from '../db.js';
import { config } from '../config.js';
import { signToken, requireRole } from '../middleware/auth.js';
import { hashPassword, safeEqual } from '../lib/password.js';
import { normCode, clean } from '../lib/validate.js';
import { loginLimiter } from '../middleware/limit.js';
import { asyncRoute } from '../lib/async.js';

import { createAdminClient } from '@supabase/server/core';
const r = Router();
const ORDER_STATUSES = ['new', 'processing', 'shipped', 'cancelled'];

r.post('/login', loginLimiter, (req, res) => {
  if (!config.adminPassword || !safeEqual(req.body?.password || '', config.adminPassword)) {
    return res.status(401).json({ error: 'סיסמה שגויה' });
  }
  res.json({ token: signToken({ role: 'admin' }) });
});

r.use(requireRole('admin'));

function couponStats(code, earnings) {
  const rows = earnings.filter((e) => e.code === code && e.status !== 'cancelled');
  const sum = (arr, key) => Math.round(arr.reduce((s, e) => s + e[key], 0) * 100) / 100;
  return {
    orders: rows.length,
    sales: sum(rows, 'sale'),
    earned: sum(rows, 'commission'),
    unpaid: sum(rows.filter((e) => e.status === 'pending'), 'commission'),
  };
}

const publicCoupon = (coupon, earnings) => {
  const { pinHash, ...rest } = coupon;
  return { ...rest, hasPin: !!pinHash, stats: couponStats(coupon.code, earnings) };
};

r.get('/products', asyncRoute(async (req,res) => {
  const {data,error}=await createAdminClient().from('products').select('*').order('id');
  if(error) throw error;
  res.json({products:data});
}));
function productPatch(body) {
  const patch={};
  for(const k of ['name','meta','category','shape','color','cap','image']) if(k in body) {
    if(typeof body[k]!=='string' || body[k].length>2000) throw new Error('Invalid '+k);
    patch[k]=body[k];
  }
  for(const k of ['price','was','stock','low_stock_threshold','unit_cost','popularity']) if(k in body) {
    const v=body[k];
    if(v===null && ['stock','was','unit_cost'].includes(k)){patch[k]=null;continue;}
    if(typeof v!=='number'||!Number.isFinite(v)||v<0||(['stock','low_stock_threshold','popularity'].includes(k)&&!Number.isInteger(v))) throw new Error('Invalid '+k);
    patch[k]=v;
  }
  for(const k of ['active','green','is_new']) if(k in body){if(typeof body[k]!=='boolean')throw new Error('Invalid '+k);patch[k]=body[k];}
  if('info' in body){if(!Array.isArray(body.info)||!body.info.every(x=>typeof x==='string'))throw new Error('Invalid info');patch.info=body.info;}
  return patch;
}
r.patch('/products/:id',asyncRoute(async(req,res)=>{
  let patch;try{patch=productPatch(req.body||{});}catch(e){return res.status(400).json({error:e.message});}
  if(!Object.keys(patch).length)return res.status(400).json({error:'No changes'});
  const {data,error}=await createAdminClient().from('products').update(patch).eq('id',req.params.id).select('*').maybeSingle();
  if(error)throw error;
  if(!data)return res.status(404).json({error:'Product not found'});
  res.json({product:data});
}));
r.post('/products',asyncRoute(async(req,res)=>{
  let patch;try{patch=productPatch(req.body||{});}catch(e){return res.status(400).json({error:e.message});}
  const id=req.body?.id;
  if(!Number.isSafeInteger(id)||id<=0||!['name','category','shape','color','cap'].every(k=>patch[k])||patch.price===undefined)return res.status(400).json({error:'Missing product fields'});
  const {data,error}=await createAdminClient().from('products').insert({...patch,id,active:patch.active??false}).select('*').single();
  if(error?.code==='23505')return res.status(409).json({error:'Product already exists'});
  if(error)throw error;
  res.status(201).json({product:data});
}));
r.get('/summary', asyncRoute(async (req, res) => {
  const { orders, earnings, coupons } = await loadAll();
  const live = orders.filter((o) => o.status !== 'cancelled');
  res.json({
    revenue: Math.round(live.reduce((s, o) => s + o.total, 0) * 100) / 100,
    orders: live.length,
    newOrders: orders.filter((o) => o.status === 'new').length,
    commissionDue: Math.round(earnings.filter((e) => e.status === 'pending').reduce((s, e) => s + e.commission, 0) * 100) / 100,
    activeCoupons: coupons.filter((c) => c.active).length,
  });
}));

r.get('/orders', asyncRoute(async (req, res) => {
  const { orders } = await loadAll();
  res.json({ orders });
}));

r.patch('/orders/:id', asyncRoute(async (req, res) => {
  const { status } = req.body || {};
  if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'סטטוס לא תקין' });
  const order = await updateOrderStatus(req.params.id, status);
  if (!order) return res.status(404).json({ error: 'הזמנה לא נמצאה' });
  res.json({ order });
}));

r.get('/coupons', asyncRoute(async (req, res) => {
  const { coupons, earnings } = await loadAll();
  res.json({ coupons: coupons.map((c) => publicCoupon(c, earnings)) });
}));

const pct = (v) => Number.isFinite(+v) && +v >= 0 && +v <= 50;

r.post('/coupons', asyncRoute(async (req, res) => {
  const code = normCode(req.body?.code);
  const name = clean(req.body?.name, 80);
  const { discount, commission, pin } = req.body || {};
  if (code.length < 3) return res.status(400).json({ error: 'קוד קופון צריך לפחות 3 תווים באנגלית או מספרים' });
  if (!name) return res.status(400).json({ error: 'הוסיפו את שם השותף' });
  if (!pct(discount) || !pct(commission)) return res.status(400).json({ error: 'אחוזים בין 0 ל-50' });
  if (!pin || String(pin).length < 4) return res.status(400).json({ error: 'קוד כניסה לשותף: לפחות 4 תווים' });
  const coupon = { code, name, discount: +discount, commission: +commission, active: true, pinHash: hashPassword(pin), createdAt: new Date().toISOString() };
  try {
    const saved = await insertCoupon(coupon);
    const { earnings } = await loadAll();
    res.status(201).json({ coupon: publicCoupon(saved, earnings) });
  } catch (err) {
    if (err.status === 409) return res.status(409).json({ error: `הקוד ${code} כבר קיים` });
    throw err;
  }
}));

r.patch('/coupons/:code', asyncRoute(async (req, res) => {
  const code = normCode(req.params.code);
  const body = req.body || {};
  const patch = {};
  if (body.name !== undefined) patch.name = clean(body.name, 80);
  if (body.active !== undefined) patch.active = !!body.active;
  if (body.discount !== undefined) {
    if (!pct(body.discount)) return res.status(400).json({ error: 'אחוזים בין 0 ל-50' });
    patch.discount = +body.discount;
  }
  if (body.commission !== undefined) {
    if (!pct(body.commission)) return res.status(400).json({ error: 'אחוזים בין 0 ל-50' });
    patch.commission = +body.commission;
  }
  if (body.pin) {
    if (String(body.pin).length < 4) return res.status(400).json({ error: 'קוד כניסה: לפחות 4 תווים' });
    patch.pinHash = hashPassword(body.pin);
  }
  const saved = await updateCoupon(code, patch);
  if (!saved) return res.status(404).json({ error: 'קופון לא נמצא' });
  const { earnings } = await loadAll();
  res.json({ coupon: publicCoupon(saved, earnings) });
}));

r.delete('/coupons/:code', asyncRoute(async (req, res) => {
  const removed = await deleteCoupon(normCode(req.params.code));
  if (!removed) return res.status(404).json({ error: 'קופון לא נמצא' });
  res.json({ ok: true });
}));

r.post('/coupons/:code/pay', asyncRoute(async (req, res) => {
  const paid = await payCoupon(normCode(req.params.code));
  res.json({ paid });
}));

export default r;
