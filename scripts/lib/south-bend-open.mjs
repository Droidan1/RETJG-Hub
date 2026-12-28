// South Bend (BL2) closed 2026-12-29. A test that works from the real date and uses BL2 as an open
// store imports this FIRST: its clock then runs from Tue 2026-12-15, noon Eastern, when BL2 traded.
const Real = Date, offset = Real.UTC(2026, 11, 15, 17) - Real.now();
globalThis.Date = class extends Real {
  constructor(...a) { if (a.length) super(...a); else super(Real.now() + offset); }
  static now() { return Real.now() + offset; }
};
