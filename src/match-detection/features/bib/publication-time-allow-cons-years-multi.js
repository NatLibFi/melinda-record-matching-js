
import createDebugLogger from 'debug';
import {testStringOrNumber} from '../../../matching-utils.js';

// We should also get copyright time and copyright/publication times from 26x
// We should also get publishing time type from f008
// We should get reprint times from f500 $a "Lisäpainos/Lisäpainokset:"

export default (options) => ({
  name: 'Publication time, allow consequent years, years from multiple sources',
  extract: ({record, recordExternal}) => {
    const debug = createDebugLogger('@natlibfi/melinda-record-matching:match-detection:features/bib/publication-time-allow-cons-years-multi');
    const label = recordExternal && recordExternal.label ? recordExternal.label : 'record';

    const f008Values = extractF008Values(record);
    debug(`${label}: f008: ${JSON.stringify(f008Values)}`);

    const f26xValues = extractF26xValues(record);
    debug(`${label}: f26x: ${JSON.stringify(f26xValues)}`);

    const f500Values = extractF500Years(record);
    debug(`${label}: f500: ${JSON.stringify(f500Values)}`);

    // We should get copyrightYear from f008Date2 to copyrightYears when f008YearType = 'r'
    // Is the original year (f008Date2) in f008YearType === 'r' comparable to copyrightYear?
    // We should handle unknown years (here or comparison?)

    // normalYears holds only real years: exactly 4 digits, excluding sentinel
    // values 0000/9999. Positions beyond a short 008 (space-padded slices),
    // open codes like 'uuuu'/'9999', and partial years like '199u' are not
    // years — unknown data must not become a score input.
    const normalYears = [...new Set(f26xValues.normalYears.concat(f008Values.f008Date1).filter(value => /^\d{4}$/u.test(String(value)) && value !== '0000' && value !== '9999'))].sort();
    const copyrightYears = [...new Set(f26xValues.copyrightYears)].sort();
    const reprintYears = [...new Set(f500Values)].sort();

    // yearRanges holds only EXPLICIT ranges with their source: a real 26x $c
    // year-range (e.g. 260$c '2000-2004') or a 008 date1+date2 combination
    // (positions 7-10 AND 11-14 both valid years). A cross-field min/max over
    // the flat year bag is NOT a range: unrelated years from mixed sources
    // (e.g. 008 date1 1980 + 260$c 2020) must not form a spanning range.
    const yearRanges = f26xValues.yearRanges.slice();
    if (isRealYear(f008Values.f008Date1) && isRealYear(f008Values.f008Date2)) {
      const date1 = parseInt(f008Values.f008Date1, 10);
      const date2 = parseInt(f008Values.f008Date2, 10);
      yearRanges.push({source: 'f008 date1+date2', min: Math.min(date1, date2), max: Math.max(date1, date2)});
    }
    debug(`Year ranges: ${JSON.stringify(yearRanges)}`);

    const combined = {normalYears, copyrightYears, reprintYears, yearRanges};

    debug(`Combined: ${JSON.stringify(combined)}`);

    return combined;

    function isRealYear(value) {
      return /^\d{4}$/u.test(String(value)) && value !== '0000' && value !== '9999';
    }

    function extractF008Values(record) {
      // Record should have only one f008 - in case of several, we handle the first one
      const value = record.get(/^008$/u)?.[0]?.value || undefined;
      if (value && testStringOrNumber(value)) {
        const f008Date1 = extractF008Date1(value);
        const f008Date2 = extractF008Date2(value);
        const f008YearType = extractF008YearType(value);
        return {f008Date1, f008Date2, f008YearType};
      }
      return {f008Date1: undefined, f008Date2: undefined, f008YearType: undefined};

      function extractF008Date1(value) {
        return String(value).slice(7, 11);
      }

      function extractF008Date2(value) {
        return String(value).slice(11, 15);
      }

      function extractF008YearType(value) {
        return String(value).slice(6, 7);
      }
    }

    function extractF26xValues(record) {
      const copyrightRegex = /^(?<copyrightPrefix>cop|cop.|c|©|p|℗)/u;
      const yearRanges = [];

      const pubNormalSubFieldValues = extractPubNormalSubfieldValues(record, copyrightRegex, yearRanges);
      debug(`Normal years: ${JSON.stringify(pubNormalSubFieldValues)}`);

      const pubF264CopySubFieldValues = extractPubF264CopySubfieldValues(record, yearRanges);
      debug(`F264 copyright years: ${JSON.stringify(pubF264CopySubFieldValues)}`);

      const pubF260CopySubFieldValues = extractPubF260CopySubfieldValues(record, copyrightRegex, yearRanges);
      debug(`F260 copyright years: ${JSON.stringify(pubF260CopySubFieldValues)}`);

      return {normalYears: pubNormalSubFieldValues, copyrightYears: [...pubF260CopySubFieldValues, ...pubF264CopySubFieldValues], yearRanges};

      function extractPubNormalSubfieldValues(record, copyrightRegex, yearRanges) {
        return record.get(/^26[04]$/u)
          .filter((field) => !(field.tag === '264' && field.ind2 === '4'))
          .flatMap(({tag, subfields}) => subfields.map(({code, value}) => ({code, value, source: `${tag}$c`})))
          .filter(({code}) => code && code === 'c')
          .filter(({value}) => value && !copyrightRegex.test(value))
          .flatMap(({value, source}) => cleanYearValue(value, source, yearRanges));
      }

      function extractPubF264CopySubfieldValues(record, yearRanges) {
        return record.get(/^264$/u)
          .filter((field) => field.ind2 === '4')
          .map(({subfields}) => subfields)
          .flat()
          .filter(({code}) => code && code === 'c')
          .filter(({value}) => value)
          .map(({value}) => value)
          .map((value) => value.replace(copyrightRegex, ''))
          .flatMap((value) => cleanYearValue(value, '264$4$c', yearRanges));
      }

      function extractPubF260CopySubfieldValues(record, copyrightRegex, yearRanges) {
        return record.get(/^260$/u)
          .map(({subfields}) => subfields)
          .flat()
          .filter(({code}) => code && code === 'c')
          .filter(({value}) => value && copyrightRegex.test(value))
          .map(({value}) => value)
          .map((value) => value.replace(copyrightRegex, ''))
          .flatMap((value) => cleanYearValue(value, '260$c', yearRanges));
      }

      function cleanYearValue(value, source, yearRanges) {
        debug(`Cleaning: ${JSON.stringify(value)}`);
        if (!value) {
          return [value];
        }
        // A YYYY-YYYY range (hyphen, en dash, or em dash) is two edition years,
        // not one flattened 6-digit token: keep the endpoints as separate years
        // and record the pair as an explicit range with its source
        const yearRangeRegex = /(\d{4})\s*[-\u2013\u2014]\s*(\d{4})/u;
        const yearRangeMatch = value.match(yearRangeRegex);
        if (yearRangeMatch) {
          const first = parseInt(yearRangeMatch[1], 10);
          const second = parseInt(yearRangeMatch[2], 10);
          yearRanges.push({source, min: Math.min(first, second), max: Math.max(first, second)});
          return [yearRangeMatch[1], yearRangeMatch[2]];
        }
        const nonAlphaNumericRegex = /[^A-Za-z0-9]/ug;
        return [value.replace(nonAlphaNumericRegex, '')];
      }
    }

    function extractF500Years(record) {

      const reprintRegex = /(?<reprint>Lisäpainokset:|Lisäpainos:)/u;
      const reprintFieldContents = record.get(/^500$/u)
        .map(({subfields}) => subfields)
        .flat()
        .filter(({code}) => code === 'a')
        .map(({value}) => value);
      //.filter(value => value.test(reprintRegex));

      debug(`f500 reprint field contents: ${JSON.stringify(reprintFieldContents)}`);

      const filteredF500 = reprintFieldContents.filter((content) => content && content.match(reprintRegex));

      debug(`f500 reprint field contents (filtered): ${JSON.stringify(filteredF500)}`);

      const reprintYears = extractReprintYears(filteredF500);

      return reprintYears;
    }

    function extractReprintYears(contents) {
      const yearRegex = /[0-9][0-9][0-9][0-9]/gu;
      const years = contents.map(content => content.match(yearRegex))
        .flat();
      debug(`${JSON.stringify(years)}`);
      const uniqYears = [...new Set(years)].sort();
      debug(`${JSON.stringify(uniqYears)}`);
      return uniqYears;
    }

  },
  compare: (a, b) => {
    const debug = createDebugLogger('@natlibfi/melinda-record-matching:match-detection:features/bib/publication-time-allow-cons-years-multi');
    debug(`Comparing ${JSON.stringify(a)} to ${JSON.stringify(b)}`);

    const [firstA] = a.normalYears ? a.normalYears : a;
    const [firstB] = b.normalYears ? b.normalYears : b;

    debug(`Comparing ${JSON.stringify(firstA)} to ${JSON.stringify(firstB)}`);

    // No-year shape: when one side has no normal years (no 4-digit year, open codes
    // like 'uuuu'/'9999' do not count) the comparison is neutral (0), not a
    // force-fail, in both directions (unknown-data neutralization). Identical
    // unknowns (e.g. 'uuuu' vs 'uuuu', no year on either side) must not score a
    // match either, so this check runs before the equality shortcut.
    if (!hasNormalYear(a) || !hasNormalYear(b)) {
      return 0;
    }

    if (firstA === firstB) {
      return 0.1;
    }

    // If either of years is a non string/number, values are not comparable
    if (!testStringOrNumber(firstA) || !testStringOrNumber(firstB)) {
      return 0;
    }

    const firstANumber = parseInt(firstA, 10);
    const firstBNumber = parseInt(firstB, 10);

    // Handle consequent years as a match
    // see publication-time for a version that does not handle consequent years as a match
    if (!(isNaN(firstANumber) || isNaN(firstBNumber)) &&
      (firstANumber + 1 === firstBNumber || firstANumber - 1 === firstBNumber)) {
      return 0.1;
    }

    // We should do something with copyrightYears, too

    // Do not give minus points if a normal publishing year is found in normal years
    const bNormalInANormal = a.normalYears.filter(aValue => b.normalYears.some(bValue => aValue === bValue));
    const aNormalInBNormal = b.normalYears.filter(bValue => a.normalYears.some(aValue => bValue === aValue));
    debug(`BNorm in ANorm: ${JSON.stringify(bNormalInANormal)}`);
    debug(`ANorm in BNorm: ${JSON.stringify(aNormalInBNormal)}`);

    if (bNormalInANormal.length > 0 || aNormalInBNormal.length > 0) {
      return 0;
    }

    // Do not give minus points if a normal publishing year is found in reprint years
    const bNormalInAReprint = a.reprintYears.filter(aValue => b.normalYears.some(bValue => aValue === bValue));
    const aNormalInBReprint = b.reprintYears.filter(bValue => a.normalYears.some(aValue => bValue === aValue));
    debug(`BNorm in AReprint: ${JSON.stringify(bNormalInAReprint)}`);
    debug(`ANorm in BReprint: ${JSON.stringify(aNormalInBReprint)}`);

    if (bNormalInAReprint.length > 0 || aNormalInBReprint.length > 0) {
      return 0;
    }

    // Do not give minus points if a normal publishing year is found in copyright years

    const bNormalInACopyright = a.copyrightYears.filter(aValue => b.normalYears.some(bValue => aValue === bValue));
    const aNormalInBCopyright= b.copyrightYears.filter(bValue => a.normalYears.some(aValue => bValue === aValue));
    debug(`BNorm in ACopyright: ${JSON.stringify(bNormalInACopyright)}`);
    debug(`ANorm in BCopyright: ${JSON.stringify(aNormalInBCopyright)}`);

    if (bNormalInACopyright.length > 0 || aNormalInBCopyright.length > 0) {
      return 0;
    }





    // A year falling inside an EXPLICIT range on the other side (a real 26x
    // year-range or a 008 date1+date2 range, e.g. 1990 in 1988-1993) is
    // compatible but not a very good match: same discounted score as
    // consecutive (±1) years, symmetric in both directions. A cross-field
    // min/max over the flat year bag is deliberately not a range.
    if (isYearInOtherSideYearRange(a, b) || isYearInOtherSideYearRange(b, a)) {
      return 0.1;
    }

    // gradablePenalty is an explicit opt-in: without it (or with anything but
    // exactly true) non-matching years keep the force-fail default of -1
    if (options?.gradablePenalty === true) {
      const gap = Math.abs(firstANumber - firstBNumber);
      if (gap <= 3) { return -0.1; }
      if (gap <= 7) { return -0.3; }
      if (gap <= 15) { return -0.5; }
      return -0.7;
    }

    return -1;

    function hasNormalYear(side) {
      return (side.normalYears || []).some(value => { 
        const str = String(value);
        return /^\d{4}$/u.test(str) && str !== '0000' && str !== '9999';
      });
    }

    function isYearInOtherSideYearRange(rangeSide, otherSide) {
      // Containment fires only against explicitly extracted ranges with a
      // source (26x $c year-range, 008 date1+date2) — never against a
      // min/max computed across the whole flat year bag
      const explicitRanges = rangeSide.yearRanges || [];
      const otherSideYears = otherSide.normalYears || [];
      return explicitRanges.some(({min, max}) => otherSideYears.some(value => {
        const number = parseInt(value, 10);
        return !isNaN(number) && number >= min && number <= max;
      }));
    }
  }
});

// https://www.loc.gov/marc/bibliographic/bd008.html
// field 008
// 06 - Type of date/Publication status
// 07-10 - Date 1
// 11-14 - Date 2
//
// 06 - Type of date/Publication status
// b - No dates given; B.C. date involved
// c - Continuing resource currently published
// d - Continuing resource ceased publication
// e - Detailed date
// i - Inclusive dates of collection
// k - Range of years of bulk of collection
// m - Multiple dates
// n - Dates unknown
// p - Date of distribution/release/issue and production/recording session when different
// q - Questionable date
// r - Reprint/reissue date and original date
// s - Single known date/probable date
// t - Publication date and copyright date
// u - Continuing resource status unknown
// | - No attempt to code
//
// 07-10 - Date 1
// 1-9 - Date digit
// # - Date element is not applicable
// u - Date element is totally or partially unknown
// |||| - No attempt to code
//
// 11-14 - Date 2
// 1-9 - Date digit
// # - Date element is not applicable
// u - Date element is totally or partially unknown
// |||| - No attempt to code
//

