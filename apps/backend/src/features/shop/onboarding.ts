import type { PrismaClient } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';

export const REQUIRED_PRICING_KEYS = ['A4:bw:false', 'A4:bw:true', 'A4:colour:false', 'A4:colour:true', 'A3:bw:false', 'A3:bw:true', 'A3:colour:false', 'A3:colour:true'] as const;

export type ShopSetupState = {
  pricingComplete: boolean;
  paymentComplete: boolean;
  complete: boolean;
  acceptingOrders: boolean;
  missing: string[];
};

export async function getShopSetupState(db: PrismaClient, shopId: string): Promise<ShopSetupState> {
  const [rules, policy, shop] = await Promise.all([
    db.shopPricingRule.findMany({ where: { shopId, retiredAt: null }, select: { paperSize: true, colourMode: true, duplex: true } }),
    db.shopPaymentPolicy.findUnique({ where: { shopId }, select: { upiEnabled: true, upiVpa: true, upiPayeeName: true, onlineEnabled: true, onlineSetupStatus: true } }),
    db.shop.findUniqueOrThrow({ where: { id: shopId }, select: { accepting: true } }),
  ]);
  const keys = new Set(rules.map((rule) => `${rule.paperSize}:${rule.colourMode}:${rule.duplex}`));
  const pricingComplete = REQUIRED_PRICING_KEYS.every((key) => keys.has(key));
  const upiComplete = Boolean(policy?.upiEnabled && policy.upiVpa && policy.upiPayeeName);
  const razorpayComplete = Boolean(policy?.onlineEnabled && policy.onlineSetupStatus === 'connected');
  const paymentComplete = upiComplete || razorpayComplete;
  const missing = [
    ...(!pricingComplete ? ['pricing'] : []),
    ...(!paymentComplete ? ['payment'] : []),
  ];
  return { pricingComplete, paymentComplete, complete: missing.length === 0, acceptingOrders: shop.accepting, missing };
}

export async function requireSetupComplete(db: PrismaClient, shopId: string) {
  const setup = await getShopSetupState(db, shopId);
  if (!setup.complete) throw new HttpError(409, 'SHOP_SETUP_REQUIRED', 'Complete pricing and payment setup before accepting customer orders.');
  return setup;
}
