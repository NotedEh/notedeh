import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { codeOf, codesIn, readPath, slugOf } from '../shared/address.ts';
import { withNewIds } from '../shared/text.ts';

test('titles become readable addresses', () => {
  for (const [title, slug] of [
    ['Holiday plan', 'holiday-plan'], ['  Prices & terms (2027)! ', 'prices-terms-2027'], ['Été à Montréal', 'ete-a-montreal'], ["Bo's bikes", 'bos-bikes'], ['会議 メモ', '会議-メモ'], ['🚲', ''], ['', ''], ['../../etc/passwd?x#y', 'etc-passwd-x-y'],
    ['one two three four five six seven eight nine ten eleven twelve thirteen', 'one-two-three-four-five-six-seven-eight-nine-ten-eleven'],
  ]) assert.equal(slugOf(title), slug);
  assert.ok(slugOf('x'.repeat(500)).length <= 60);
});

test('only the code of an address counts', () => {
  const id = randomUUID(), code = codeOf(id);
  assert.match(code, /^[0-9a-hjkmnp-tv-z]{9}$/);
  assert.equal(codeOf('00000000-0000-4000-8000-000000000000'), '000000000');
  assert.equal(codeOf('ffffffff-ffff-4fff-bfff-ffffffffffff'), 'zzzzzzzzz');
  for (const path of [`/page/${code}`, `/page/holiday-plan-${code}`, `/page/another-title-${code}/`, `/page/${encodeURIComponent('会議')}-${code}`, `/page/x-${code.toUpperCase()}`]) assert.deepEqual(readPath(path), { code }, path);
  assert.deepEqual(readPath(`/page/${id}`), { id });
  for (const path of ['/page/', '/page/holiday-plan', `/page/x${code}`, `/page/a/${code}`, `/person/${code}`, `/page/${id}x`]) assert.equal(readPath(path), null, path);
});

test('typed addresses in a copy lead to the copy', () => {
  const [from, to, other] = [randomUUID(), randomUUID(), randomUUID()];
  const link = (href: string) => ({ type: 'link', href, content: 'x' });
  const copy = withNewIds([link(`https://n.example/page/plan-${codeOf(from)}`), link(`/page/${codeOf(other)}`), link(`/page/${from}`), { text: `plan-${codeOf(from)}` }], new Map([[from, to]]));
  assert.deepEqual(copy, [link(`https://n.example/page/${to}`), link(`/page/${codeOf(other)}`), link(`/page/${to}`), { text: `plan-${codeOf(from)}` }]);
  assert.deepEqual(codesIn(JSON.stringify([link(`/page/plan-${codeOf(from)}#x`), link(`/page/${from}`)])), [codeOf(from)]);
});
