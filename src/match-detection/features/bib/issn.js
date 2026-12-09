import {uniqArray} from '@natlibfi/marc-record-validators-melinda/dist/utils.js';
import createDebugLogger from 'debug';

const debug = createDebugLogger('@natlibfi/melinda-record-matching:match-detection:features:issn');
const debugData = debug.extend('data');

export default ({positiveWeight = 0.2} = {}) => {
  if (typeof positiveWeight !== 'number' || !Number.isFinite(positiveWeight) || positiveWeight < 0) {
    throw new Error(`issn: positiveWeight must be a finite number >= 0, got ${String(positiveWeight)}`);
  }

  return {
    name: 'ISSN',
    extract: ({record/*, recordExternal*/}) => {
      //const label = recordExternal && recordExternal.label ? recordExternal.label : 'record';

      return getIssns();

      function getIssns() {
        const fields = record.get(/^022$/u);
        if (fields.length === 0) {
          return [];
        }

        debug(`\t ${fields.length} potential ISSN fields (${fields[0].tag})`);
        const subfieldCodes = ['a', 'y', 'z']
        //debug(`\t subfield codes: '${subfieldCodes.join("', '")}'`);
        const subfieldValues = fields.flatMap(f => f.subfields.filter(sf => subfieldCodes.includes(sf.code)).map(sf => sf.value));
        //debug(`\t cand values: '${subfieldValues.join("', '")}'`);
        // Stripping punctuaction with substring here is pretty quick and dirty approach...
        const formatValidValues = subfieldValues?.map(val => normalizeSubfieldValue(val)).filter(val => isValidIssn(val));
        if (!formatValidValues) {
          return [];
        }
        // ISO 7159 check-digit validity is noted for observability only: invalid-identical
        // ISSNs are still extracted and scored exactly like valid ones (deliberately; see fixtures).
        formatValidValues.filter(val => !hasValidIssnCheckDigit(val)).forEach(val => {
          debug(`ISSN '${val}' has an invalid check digit (ISO 7159)`);
        });
        return uniqArray(formatValidValues);
      }

      function normalizeSubfieldValue(val) {
        return val.replace(/[., :;].*$/u, '');
      }

      // Format check only (matches the historical behavior that invalid-identical ISSNs
      // still score, pinned by test fixtures 03 and 14).
      function isValidIssn(val) {
        return /^[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9X]$/u.test(val);
      }

      // ISO 7159 ISSN check digit: treat the ISSN as 8 digits (check char X = 10),
      // multiply digits by weights 8,7,6,5,4,3,2,1 and sum; the sum must be 0 mod 11.
      // Used for debug logging only -- it does NOT affect extraction or scoring.
      function hasValidIssnCheckDigit(val) {
        const digits = val.replace(/-/u, '').split('').map(ch => (ch === 'X' ? 10 : Number(ch)));
        const sum = digits.reduce((sum, digit, index) => sum + digit * (8 - index), 0);
        return sum % 11 === 0;
      }
    },
    compare: (aa, bb) => {
      debugData(`Comparing ISSN sets ${JSON.stringify(aa)} and ${JSON.stringify(bb)}`);
      if (aa.length === 0 || bb.length === 0) {
        // No data for decision
        return 0;
      }
      const firstSharedIssn = aa.find(val => bb.includes(val));
      if (firstSharedIssn) {
        debug(`\t Shared ISSN found: '${firstSharedIssn}'`);
        // The positive weight is a factory option (validated at construction, defaults to 0.2);
        // the negative case is fixed at -0.2
        return positiveWeight;
      }
      return -0.2;
    }
  };
};
