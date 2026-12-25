import { CLASS_SCOPE, classSignature, parseClassPrefs, serializeClassPrefs } from './class';
import { EMPTY_FILTER, VehicleFilter } from './vehicles';

describe('class view', () => {
  it('takes the vehicles nobody decided on by default', () => {
    expect(CLASS_SCOPE.filter).toEqual({ ...EMPTY_FILTER, classCheck: ['undecided'] });
  });

  it('parses its prefs over the default and round-trips them', () => {
    expect(parseClassPrefs(null)).toEqual({ filter: null });
    expect(parseClassPrefs({ filter: 'nope' })).toEqual({ filter: null });
    const filter: VehicleFilter = { ...EMPTY_FILTER, classCheck: ['open'], class: ['Lkw'] };
    expect(parseClassPrefs(JSON.parse(JSON.stringify(serializeClassPrefs({ filter }))))).toEqual({ filter });
    // the default is stored as none
    expect(parseClassPrefs({ filter: { classCheck: 'undecided' } })).toEqual({ filter: null });
    expect(serializeClassPrefs({ filter: null })).toEqual({});
  });

  it('tells sessions apart by their filter', () => {
    expect(classSignature(CLASS_SCOPE.filter)).not.toBe(classSignature(EMPTY_FILTER));
  });
});
