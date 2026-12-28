// External programs (automation part): only passes data changes and times to server.js, which checks the conditions
// and starts programs through host.js.
// Runs only for the map open in the browser, with the plugin on and permitted (server/core/autohost.js)
export default async function (ctx) {
  // First record the current state, so that later only nodes that newly match a condition start a program
  await ctx.callOwn('on_change', { ids: [] });
  // Data changed: pass the changed nodes (runs for nodes that newly match the when condition)
  ctx.onChange({ wait: 500 }, async (ev, { callOwn }) => { if (ev.ids?.length) await callOwn('on_change', { ids: ev.ids }); });
  // Time: every 30 seconds, check whether an interval (every) or time of day (daily) has come
  ctx.every('30s', async ({ callOwn }) => { await callOwn('tick', {}); });
}
