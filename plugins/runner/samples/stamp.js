// Sample (Node): adds a tag with the current date and time to the calling node, and the arguments as child nodes
// Run settings: pass only the node itself, with the node text placeholder as an example argument. The input is JSON
// on standard input, and the whole output is the result as JSON
let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { text += c; });
process.stdin.on('end', () => {
  const input = JSON.parse(text || '{}');
  const now = new Date().toLocaleString();
  const args = process.argv.slice(2);
  process.stdout.write(JSON.stringify({
    node: { attrs: { 'Last run': now } },
    children: args.length ? [`Arguments: ${args.join(' / ')} (${now})`] : [],
    notify: `Wrote the current time to “${input.node?.text || ''}”`,
  }));
});
