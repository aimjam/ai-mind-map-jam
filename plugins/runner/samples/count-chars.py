# Sample (Python): counts the characters of the calling node's descendants, writes the number to a tag, and prints
# the list of children
# Run settings: pass the node and its descendants. The result is returned in an output line "@mindmap {…}" (other
# output is only logged)
import json
import os

with open(os.environ['MINDMAP_INPUT'], encoding='utf-8') as f:
    data = json.load(f)
node = data.get('node') or {}


def count(n):
    return len(n.get('text', '')) + sum(count(c) for c in n.get('children') or [])


if 'children' not in node:
    # No child data (only the node itself was passed). Report it instead of writing 0
    print('@mindmap ' + json.dumps({'notify': 'No child data was passed. In Run settings… on the References tab, set Input data to “Node and descendants”.', 'level': 'warn'}, ensure_ascii=False))
else:
    total = count(node) - len(node.get('text', ''))
    for c in node['children']:
        print(f"- {c.get('text', '')} ({count(c)} characters)")
    print('@mindmap ' + json.dumps({'node': {'attrs': {'Characters': total}}, 'notify': f"The descendants have {total} characters"}, ensure_ascii=False))
