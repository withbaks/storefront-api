import { decimalToMinorUnits } from './money';

describe('decimalToMinorUnits', () => {
  it('converts without float drift', () => {
    expect(decimalToMinorUnits('19.99')).toBe(1999);
    expect(decimalToMinorUnits('0.10')).toBe(10);
    expect(decimalToMinorUnits('1.005')).toBe(101); // half-up to 2dp then *100
  });
});
