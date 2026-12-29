import { describe, expect, it } from 'vitest';
import { calculatePrice, validatePriceOptions } from './pricing.js';

describe('trusted server pricing', () => {
  it('calculates simplex and duplex sheets from server page count and multiplies copies', () => {
    const options = validatePriceOptions({ paperSize: 'A3', colourMode: 'colour', duplex: true, copies: 3 });
    expect(calculatePrice(5, options, 125)).toEqual({
      amountPaise: 1125,
      calculation: { validatedPageCount: 5, copies: 3, sheetsPerCopy: 3, sheetCount: 9, pricePerSheetPaise: 125, amountPaise: 1125, currency: 'INR' },
    });
  });
  it('rejects client-supplied price fields and unsupported options', () => {
    expect(() => validatePriceOptions({ paperSize: 'A4', colourMode: 'bw', duplex: false, copies: 1, amountPaise: 1 })).toThrow();
    expect(() => validatePriceOptions({ paperSize: 'Legal', colourMode: 'bw', duplex: false, copies: 1 })).toThrow();
    expect(() => validatePriceOptions({ paperSize: 'A4', colourMode: 'bw', duplex: false, copies: 101 })).toThrow();
  });
  it('rejects absent/invalid server page counts and amount overflow', () => {
    const options = validatePriceOptions({ paperSize: 'A4', colourMode: 'bw', duplex: false, copies: 100 });
    expect(() => calculatePrice(0, options, 10)).toThrow();
    expect(() => calculatePrice(100_000, options, 100_000_000)).toThrow();
  });
  it('applies shop minimum and service charges in paise', () => {
    const options = validatePriceOptions({ paperSize: 'A4', colourMode: 'bw', duplex: false, copies: 1 });
    expect(calculatePrice(1, options, 100, { serviceChargePaise: 25, minimumOrderPaise: 500 })).toEqual({
      amountPaise: 500,
      calculation: { validatedPageCount: 1, copies: 1, sheetsPerCopy: 1, sheetCount: 1, pricePerSheetPaise: 100, amountPaise: 500, currency: 'INR', printPaise: 100, serviceChargePaise: 25, minimumOrderPaise: 500 },
    });
  });
});
