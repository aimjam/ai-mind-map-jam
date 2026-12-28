// Screen part of the formula plugin: calculates "=" formulas in tag values and shows the results with Σ on the chips
// (api.compute).
// Suggests formula parts in the value fields of the metadata panel, tag window, and table (api.inputAssist).
// Reading and calculating formulas is shared with the app (computeCalcs in shared/model.js, input help in
// app/formula.js).
// In maps where the plugin is off, formulas are shown as plain text, without results, Σ, or suggestions, until it is
// turned on again.
import { computeCalcs, calcUsesFiltered } from '/shared/model.js';
import { attachFormulaAssist } from '/app/formula.js';

export default function (api) {
  api.compute({
    id: 'formula', formula: true,
    usesFilter: (doc) => calcUsesFiltered(doc), // If a formula uses the filtered scope, calculate again whenever the filter changes
    run: (doc, { match }) => computeCalcs(doc, { match, locale: api.S.locale }),
  });
  api.inputAssist({ id: 'formula-assist', attach: (input, opts) => attachFormulaAssist(input, opts) });
}
