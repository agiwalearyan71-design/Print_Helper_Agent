import type { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../../middleware/errors.js';

const trustedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']);

export type PriceOptions = { paperSize: 'A4' | 'A3'; colourMode: 'bw' | 'colour'; duplex: boolean; copies: number };
export function validatePriceOptions(value: unknown): PriceOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new HttpError(400, 'INVALID_PRINT_OPTIONS', 'Choose valid print options.');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).sort().join(',') !== ['colourMode', 'copies', 'duplex', 'paperSize'].sort().join(','))
    throw new HttpError(400, 'INVALID_PRINT_OPTIONS', 'Print options contain unsupported fields.');
  if (!['A4', 'A3'].includes(String(input.paperSize)) || !['bw', 'colour'].includes(String(input.colourMode)) || typeof input.duplex !== 'boolean' || !Number.isSafeInteger(input.copies) || Number(input.copies) < 1 || Number(input.copies) > 100)
    throw new HttpError(400, 'INVALID_PRINT_OPTIONS', 'Choose supported paper, colour, duplex and copy options.');
  return { paperSize: input.paperSize as PriceOptions['paperSize'], colourMode: input.colourMode as PriceOptions['colourMode'], duplex: input.duplex, copies: Number(input.copies) };
}

export function calculatePrice(pageCount: number, options: PriceOptions, pricePerSheetPaise: number, charges: { minimumOrderPaise?: number; serviceChargePaise?: number } = {}) {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 100_000)
    throw new HttpError(422, 'DOCUMENT_PAGE_COUNT_INVALID', 'Validated document page information is unavailable.');
  if (!Number.isSafeInteger(pricePerSheetPaise) || pricePerSheetPaise < 0)
    throw new HttpError(503, 'PRICING_RULE_INVALID', 'Shop pricing is not configured correctly.');
  const sheetsPerCopy = options.duplex ? Math.ceil(pageCount / 2) : pageCount;
  const sheetCount = sheetsPerCopy * options.copies;
  const printPaise = sheetCount * pricePerSheetPaise;
  const serviceChargePaise = charges.serviceChargePaise ?? 0;
  const minimumOrderPaise = charges.minimumOrderPaise ?? 0;
  if (![serviceChargePaise, minimumOrderPaise].every((value) => Number.isSafeInteger(value) && value >= 0))
    throw new HttpError(503, 'PRICING_RULE_INVALID', 'Shop pricing charges are not configured correctly.');
  const amountPaise = Math.max(printPaise + serviceChargePaise, minimumOrderPaise);
  if (!Number.isSafeInteger(amountPaise) || amountPaise > 2_147_483_647)
    throw new HttpError(422, 'PRICE_OUT_OF_RANGE', 'The calculated price is outside the supported range.');
  const calculation = { validatedPageCount: pageCount, copies: options.copies, sheetsPerCopy, sheetCount, pricePerSheetPaise, amountPaise, currency: 'INR' as const, ...(serviceChargePaise || minimumOrderPaise ? { printPaise, serviceChargePaise, minimumOrderPaise } : {}) };
  return { amountPaise, calculation };
}

export async function createPricingRule(db: PrismaClient, input: { shopId: string; actorId?: string; ip?: string; paperSize: PriceOptions['paperSize']; colourMode: PriceOptions['colourMode']; duplex: boolean; pricePerSheetPaise: number }, now = new Date()) {
  if (!Number.isSafeInteger(input.pricePerSheetPaise) || input.pricePerSheetPaise < 0 || input.pricePerSheetPaise > 100_000_000)
    throw new HttpError(400, 'INVALID_PRICE', 'Price per sheet must be a nonnegative paise amount.');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${input.shopId} FOR UPDATE`;
    const previous = await tx.shopPricingRule.findFirst({
      where: { shopId: input.shopId, paperSize: input.paperSize, colourMode: input.colourMode, duplex: input.duplex },
      orderBy: { version: 'desc' }, select: { id: true, version: true, retiredAt: true },
    });
    if (previous && !previous.retiredAt)
      await tx.shopPricingRule.update({ where: { id: previous.id }, data: { retiredAt: now } });
    const rule = await tx.shopPricingRule.create({ data: {
      shopId: input.shopId, paperSize: input.paperSize, colourMode: input.colourMode,
      duplex: input.duplex, version: (previous?.version ?? 0) + 1,
      pricePerSheetPaise: input.pricePerSheetPaise, effectiveAt: now,
    } });
    if (input.actorId) await tx.activityLog.create({ data: { actorId: input.actorId, action: 'shop_pricing_rule_created', details: `${input.shopId}:${rule.id}:${rule.version}`, ip: (input.ip ?? '').slice(0, 100) } });
    return rule;
  });
}

export async function savePricingConfiguration(db: PrismaClient, input: { shopId: string; actorId: string; ip?: string; minimumOrderPaise: number; serviceChargePaise: number; rules: { paperSize: PriceOptions['paperSize']; colourMode: PriceOptions['colourMode']; duplex: boolean; pricePerSheetPaise: number }[] }, now = new Date()) {
  if (![input.minimumOrderPaise, input.serviceChargePaise].every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000))
    throw new HttpError(400, 'INVALID_PRICE_CHARGES', 'Minimum and service charges must be nonnegative paise amounts.');
  if (input.rules.length !== 8 || new Set(input.rules.map((rule) => `${rule.paperSize}:${rule.colourMode}:${rule.duplex}`)).size !== 8)
    throw new HttpError(400, 'INCOMPLETE_PRICING', 'Configure one price for every supported paper, colour and duplex combination.');
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Shop" WHERE id=${input.shopId} FOR UPDATE`;
    const settings = await tx.shopPricingSettings.upsert({ where: { shopId: input.shopId }, create: { shopId: input.shopId, minimumOrderPaise: input.minimumOrderPaise, serviceChargePaise: input.serviceChargePaise, updatedById: input.actorId }, update: { minimumOrderPaise: input.minimumOrderPaise, serviceChargePaise: input.serviceChargePaise, updatedById: input.actorId } });
    for (const ruleInput of input.rules) {
      if (!Number.isSafeInteger(ruleInput.pricePerSheetPaise) || ruleInput.pricePerSheetPaise < 0 || ruleInput.pricePerSheetPaise > 100_000_000)
        throw new HttpError(400, 'INVALID_PRICE', 'Price per sheet must be a nonnegative paise amount.');
      const previous = await tx.shopPricingRule.findFirst({ where: { shopId: input.shopId, paperSize: ruleInput.paperSize, colourMode: ruleInput.colourMode, duplex: ruleInput.duplex }, orderBy: { version: 'desc' }, select: { id: true, version: true, retiredAt: true } });
      if (previous && !previous.retiredAt) await tx.shopPricingRule.update({ where: { id: previous.id }, data: { retiredAt: now } });
      await tx.shopPricingRule.create({ data: { shopId: input.shopId, ...ruleInput, version: (previous?.version ?? 0) + 1, effectiveAt: now } });
    }
    await tx.activityLog.create({ data: { actorId: input.actorId, action: 'shop_pricing_configuration_updated', details: input.shopId, ip: (input.ip ?? '').slice(0, 100) } });
    return settings;
  });
}

export async function createOrderPriceSnapshot(db: PrismaClient, input: { orderId: string; shopId: string }, now = new Date()) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PrintOrder" WHERE id=${input.orderId} AND "shopId"=${input.shopId} FOR UPDATE`;
    const order = await tx.printOrder.findFirst({
      where: { id: input.orderId, shopId: input.shopId },
      include: { priceSnapshot: true, files: { select: { status: true, securityStatus: true, pageCount: true, securityCheckedAt: true, detectedContentType: true, sha256: true, normalizedKey: true, failureCode: true } }, uploadSessions: { orderBy: { createdAt: 'desc' }, take: 1, select: { printOptions: true } }, shop: { select: { pricingSettings: true } } },
    });
    if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    if (order.priceSnapshot) return order.priceSnapshot;
    if (!order.files.length || order.files.some((file) => file.status !== 'uploaded' || file.securityStatus !== 'passed' || !file.securityCheckedAt || !file.detectedContentType || !trustedTypes.has(file.detectedContentType) || !file.sha256 || !/^[a-f0-9]{64}$/i.test(file.sha256) || !file.normalizedKey || file.failureCode !== null || !Number.isSafeInteger(file.pageCount) || (file.pageCount ?? 0) < 1))
      throw new HttpError(409, 'DOCUMENT_NOT_READY', 'Pricing requires validated pages for every secure uploaded file.');
    const session = order.uploadSessions[0];
    if (!session) throw new HttpError(409, 'PRINT_OPTIONS_UNAVAILABLE', 'Validated customer print options are unavailable.');
    const options = validatePriceOptions(session.printOptions);
    const pageCount = order.files.reduce((sum, file) => sum + (file.pageCount ?? 0), 0);
    const rule = await tx.shopPricingRule.findFirst({
      where: { shopId: input.shopId, paperSize: options.paperSize, colourMode: options.colourMode, duplex: options.duplex, effectiveAt: { lte: now }, OR: [{ retiredAt: null }, { retiredAt: { gt: now } }] },
      orderBy: { version: 'desc' },
    });
    if (!rule) throw new HttpError(503, 'PRICING_UNAVAILABLE', 'This shop has no effective rule for these print options.');
    const priced = calculatePrice(pageCount, options, rule.pricePerSheetPaise, order.shop.pricingSettings ?? undefined);
    const snapshot = await tx.orderPriceSnapshot.create({ data: {
      orderId: order.id, shopId: order.shopId, ruleId: rule.id, ruleVersion: rule.version,
      amountPaise: priced.amountPaise, options: options as unknown as Prisma.InputJsonValue,
      calculation: priced.calculation as unknown as Prisma.InputJsonValue,
    } });
    await tx.printOrder.update({ where: { id: order.id }, data: { amountPaise: snapshot.amountPaise } });
    return snapshot;
  });
}
