// Automation part of the formula plugin, run in a separate process by server/core/autohost.js:
// whenever the map changes, it waits for a pause, calculates the formulas again, and saves the results in meta.calc
// of the nodes (recalc in server.js).
// AI agents (get_node), other plugins, and lists of other maps can then use the results as values.
// Its own saves do not trigger it. It writes only calculated values (a derived tool), so it needs no permission
export default function (ctx) {
  ctx.onChange({ wait: 300 }, (_ev, { callOwn }) => callOwn('recalc'));
  return ctx.callOwn('recalc').then(() => undefined); // Once at the start (the map was opened or the plugin turned on)
}
