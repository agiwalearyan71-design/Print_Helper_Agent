import QRCode from 'qrcode';

export async function generateShopQr(shopCode: string, appOrigin: string) {
  const publicUrl = new URL('/print', appOrigin);
  publicUrl.searchParams.set('shop', shopCode);
  const qrPayload = publicUrl.toString();
  const qrDataUrl = await QRCode.toDataURL(qrPayload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 256,
  });
  return { shopCode, qrPayload, qrDataUrl };
}
