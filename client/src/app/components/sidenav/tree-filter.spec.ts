import { filterPinnedTree, filterTree } from './tree-filter';
import { TreeNode } from '../../models/issue.model';

describe('tree-filter', () => {
  function task(number: number, title: string, state = 'OPEN', labels: string[] = [], author = ''): TreeNode {
    return { number, title, kind: 'TASK', state, hasActiveBranch: false, labels, author, children: [] };
  }

  function initiative(
    number: number,
    title: string,
    children: TreeNode[],
    state = 'OPEN',
    author = '',
  ): TreeNode {
    return { number, title, kind: 'INITIATIVE', state, hasActiveBranch: false, labels: [], author, children };
  }

  it('with no filter text and hideShipped off, returns everything unchanged', () => {
    const tree = [task(1, 'A'), initiative(2, 'B', [task(3, 'C')])];

    expect(filterTree(tree, '', false)).toEqual(tree);
  });

  it('a leaf task matches by number or title, case-insensitively', () => {
    const tree = [task(42, 'Fix the thing')];

    expect(filterTree(tree, 'fix the', false)).toEqual(tree);
    expect(filterTree(tree, '#42', false)).toEqual(tree);
    expect(filterTree(tree, 'no match', false)).toEqual([]);
  });

  it('an initiative matching the filter keeps all of its children', () => {
    const tree = [initiative(1, 'Big project', [task(2, 'Unrelated child title')])];

    const result = filterTree(tree, 'big project', false);

    expect(result).toHaveSize(1);
    expect(result[0].children).toHaveSize(1);
    expect(result[0].children[0].number).toBe(2);
  });

  it('an initiative not matching the filter keeps only children that do', () => {
    const tree = [initiative(1, 'Umbrella', [task(2, 'Matches search'), task(3, 'Does not')])];

    const result = filterTree(tree, 'matches', false);

    expect(result).toHaveSize(1);
    expect(result[0].children).toHaveSize(1);
    expect(result[0].children[0].number).toBe(2);
  });

  it('an initiative with no matching children at all is dropped', () => {
    const tree = [initiative(1, 'Umbrella', [task(2, 'Nope'), task(3, 'Also nope')])];

    expect(filterTree(tree, 'nothing matches this', false)).toEqual([]);
  });

  it('hideShipped drops closed leaf tasks', () => {
    const tree = [task(1, 'Open one', 'OPEN'), task(2, 'Closed one', 'CLOSED')];

    const result = filterTree(tree, '', true);

    expect(result).toHaveSize(1);
    expect(result[0].number).toBe(1);
  });

  it('hideShipped keeps an issue deleted on GitHub (#1035): it is shown, not shipped', () => {
    const tree = [task(1, 'Deleted, work area still here', 'DELETED'), task(2, 'Closed one', 'CLOSED')];

    const result = filterTree(tree, '', true);

    expect(result.map((n) => n.number)).toEqual([1]);
  });

  it('hideShipped drops a closed initiative unless it has a surviving open child', () => {
    const shipped = initiative(1, 'Shipped umbrella', [task(2, 'Also closed', 'CLOSED')], 'CLOSED');
    const withOpenChild = initiative(
      3,
      'Closed umbrella, open child',
      [task(4, 'Still open', 'OPEN')],
      'CLOSED',
    );

    const result = filterTree([shipped, withOpenChild], '', true);

    expect(result).toHaveSize(1);
    expect(result[0].number).toBe(3);
    expect(result[0].children).toHaveSize(1);
  });

  it('an active filter never resurrects a shipped node', () => {
    const tree = [task(1, 'Closed match', 'CLOSED')];

    expect(filterTree(tree, 'closed match', true)).toEqual([]);
  });

  it('with no tags selected, the tag filter is a no-op', () => {
    const tree = [task(1, 'A', 'OPEN', ['bug']), task(2, 'B', 'OPEN', [])];

    expect(filterTree(tree, '', false, [])).toEqual(tree);
  });

  it('a tag filter drops leaf tasks that carry none of the selected tags', () => {
    const tree = [
      task(1, 'Bug', 'OPEN', ['bug']),
      task(2, 'Docs', 'OPEN', ['documentation']),
      task(3, 'Untagged', 'OPEN', []),
    ];

    const result = filterTree(tree, '', false, ['bug']);

    expect(result).toHaveSize(1);
    expect(result[0].number).toBe(1);
  });

  it('selecting more than one tag matches a node carrying any of them (ORed)', () => {
    const tree = [
      task(1, 'Bug', 'OPEN', ['bug']),
      task(2, 'Docs', 'OPEN', ['documentation']),
      task(3, 'Question', 'OPEN', ['question']),
    ];

    const result = filterTree(tree, '', false, ['bug', 'documentation']);

    expect(result.map((n) => n.number)).toEqual([1, 2]);
  });

  it('a tag filter drops an initiative unless it has a surviving child with a selected tag', () => {
    const noMatch = initiative(1, 'No matching tags', [task(2, 'Untagged', 'OPEN', [])]);
    const withMatch = initiative(3, 'Umbrella', [task(4, 'Bug', 'OPEN', ['bug'])]);

    const result = filterTree([noMatch, withMatch], '', false, ['bug']);

    expect(result).toHaveSize(1);
    expect(result[0].number).toBe(3);
    expect(result[0].children).toHaveSize(1);
  });

  it('the tag filter combines with hideShipped and the text filter (ANDed)', () => {
    const tree = [
      task(1, 'Match', 'CLOSED', ['bug']),
      task(2, 'Match', 'OPEN', ['documentation']),
      task(3, 'Match', 'OPEN', ['bug']),
    ];

    const result = filterTree(tree, 'match', true, ['bug']);

    expect(result).toHaveSize(1);
    expect(result[0].number).toBe(3);
  });

  it('a hidden tag (#999) drops any node carrying it, ANDed with the shown tags', () => {
    const tree = [
      task(1, 'Bug', 'OPEN', ['bug']),
      task(2, 'Wontfix bug', 'OPEN', ['bug', 'wontfix']),
      task(3, 'Untagged', 'OPEN', []),
    ];

    expect(filterTree(tree, '', false, [], () => false, [], ['wontfix']).map((n) => n.number)).toEqual([1, 3]);
    expect(filterTree(tree, '', false, ['bug'], () => false, [], ['wontfix']).map((n) => n.number)).toEqual([1]);
  });

  it('a hidden tag (#999) drops a hidden child but keeps its initiative when another child survives', () => {
    const tree = [initiative(1, 'Umbrella', [task(2, 'Keep', 'OPEN', []), task(3, 'Drop', 'OPEN', ['wontfix'])])];

    const result = filterTree(tree, '', false, [], () => false, [], ['wontfix']);

    expect(result).toHaveSize(1);
    expect(result[0].children.map((c) => c.number)).toEqual([2]);
  });

  it('an open agent session (#263) does not exempt a node from a hidden tag (#999)', () => {
    const tree = [task(1, 'Hidden', 'OPEN', ['wontfix'])];

    expect(filterTree(tree, '', false, [], () => true, [], ['wontfix'])).toEqual([]);
  });

  it('with no author selected, the author filter (#930) is a no-op', () => {
    const tree = [task(1, 'A', 'OPEN', [], 'alice'), task(2, 'B', 'OPEN', [], 'bob')];

    expect(filterTree(tree, '', false, [], () => false, [])).toEqual(tree);
  });

  it('an author filter (#930) drops leaf tasks another login opened', () => {
    const tree = [task(1, 'A', 'OPEN', [], 'alice'), task(2, 'B', 'OPEN', [], 'bob'), task(3, 'C')];

    const result = filterTree(tree, '', false, [], () => false, ['alice']);

    expect(result.map((n) => n.number)).toEqual([1]);
  });

  it('an author filter (#930) keeps an initiative another login opened only for its matching children', () => {
    const tree = [
      initiative(1, 'Theirs', [task(2, 'Mine', 'OPEN', [], 'alice'), task(3, 'Theirs too', 'OPEN', [], 'bob')], 'OPEN', 'bob'),
      initiative(4, 'Mine', [task(5, 'Theirs', 'OPEN', [], 'bob')], 'OPEN', 'alice'),
      initiative(6, 'Nothing of mine', [task(7, 'Theirs', 'OPEN', [], 'bob')], 'OPEN', 'bob'),
    ];

    const result = filterTree(tree, '', false, [], () => false, ['alice']);

    expect(result.map((n) => n.number)).toEqual([1, 4]);
    expect(result[0].children.map((c) => c.number)).toEqual([2]);
    // A matching initiative keeps its children, but each child still has to match.
    expect(result[1].children).toEqual([]);
  });

  it('the author filter (#930) combines with hideShipped and the text filter (ANDed)', () => {
    const tree = [
      task(1, 'Match', 'CLOSED', [], 'alice'),
      task(2, 'Match', 'OPEN', [], 'bob'),
      task(3, 'Other', 'OPEN', [], 'alice'),
      task(4, 'Match', 'OPEN', [], 'alice'),
    ];

    const result = filterTree(tree, 'match', true, [], () => false, ['alice']);

    expect(result.map((n) => n.number)).toEqual([4]);
  });

  it('several selected authors (#947) OR together: a node opened by any of them matches', () => {
    const tree = [task(1, 'A', 'OPEN', [], 'alice'), task(2, 'B', 'OPEN', [], 'bob'), task(3, 'C', 'OPEN', [], 'carol')];

    const result = filterTree(tree, '', false, [], () => false, ['alice', 'carol']);

    expect(result.map((n) => n.number)).toEqual([1, 3]);
  });

  it('an open agent session (#263) does not exempt a node from the author filter (#930)', () => {
    const tree = [task(1, 'Theirs, with an agent', 'OPEN', [], 'bob')];

    expect(filterTree(tree, '', false, [], () => true, ['alice'])).toEqual([]);
  });

  it('an open agent session (#263) exempts a closed leaf task from hideShipped', () => {
    const tree = [task(1, 'Closed but has an agent session', 'CLOSED')];

    const result = filterTree(tree, '', true, [], () => true);

    expect(result).toEqual(tree);
  });

  it('an open agent session (#263) exempts a leaf task from the text filter', () => {
    const tree = [task(1, 'No match here')];

    const result = filterTree(tree, 'nope', false, [], () => true);

    expect(result).toEqual(tree);
  });

  it('an open agent session (#263) does not exempt a node from the tag filter', () => {
    const tree = [task(1, 'Untagged', 'OPEN', [])];

    const result = filterTree(tree, '', false, ['bug'], () => true);

    expect(result).toEqual([]);
  });

  it('without an open agent session (#263), hideShipped and the text filter behave exactly as before', () => {
    const tree = [task(1, 'Closed one', 'CLOSED'), task(2, 'Open one', 'OPEN')];

    expect(filterTree(tree, '', true, [], () => false)).toEqual([task(2, 'Open one', 'OPEN')]);
    expect(filterTree(tree, 'no match', false, [], () => false)).toEqual([]);
  });

  it('an open agent session (#263) on a closed initiative keeps it and its closed children', () => {
    const shipped = initiative(1, 'Shipped, has agent session', [task(2, 'Also closed', 'CLOSED')], 'CLOSED');

    const result = filterTree([shipped], '', true, [], () => true);

    expect(result).toEqual([shipped]);
  });
});

describe('filterPinnedTree', () => {
  function task(number: number, title: string, state = 'OPEN', labels: string[] = [], author = ''): TreeNode {
    return { number, title, kind: 'TASK', state, hasActiveBranch: false, labels, author, children: [] };
  }

  it('unlike filterTree, a shipped pinned entry is never dropped', () => {
    const pinned = [task(1, 'Closed but pinned', 'CLOSED')];

    expect(filterPinnedTree(pinned, '', true)).toEqual(pinned);
  });

  it('unlike filterTree, a pinned entry with none of the selected tags is never dropped', () => {
    const pinned = [task(1, 'Pinned, untagged', 'OPEN', [])];

    expect(filterPinnedTree(pinned, '', false, ['bug'])).toEqual(pinned);
  });

  it('unlike filterTree, a pinned entry carrying a hidden tag (#999) is never dropped, but its hidden children are', () => {
    const pinned: TreeNode = {
      number: 1,
      title: 'Pinned, hidden tag',
      kind: 'INITIATIVE',
      state: 'OPEN',
      hasActiveBranch: false,
      labels: ['wontfix'],
      author: '',
      children: [task(2, 'Keep', 'OPEN', []), task(3, 'Drop', 'OPEN', ['wontfix'])],
    };

    const result = filterPinnedTree([pinned], '', false, [], () => false, [], ['wontfix']);

    expect(result).toHaveSize(1);
    expect(result[0].children.map((c) => c.number)).toEqual([2]);
  });

  it('unlike filterTree, a pinned entry another login opened is never dropped (#930)', () => {
    const pinned = [task(1, 'Pinned, theirs', 'OPEN', [], 'bob')];

    expect(filterPinnedTree(pinned, '', false, [], () => false, ['alice'])).toEqual(pinned);
  });

  it("a pinned initiative's children still respect the author filter (#930)", () => {
    const initiative: TreeNode = {
      number: 1,
      title: 'Pinned initiative',
      kind: 'INITIATIVE',
      state: 'OPEN',
      hasActiveBranch: false,
      labels: [],
      author: 'bob',
      children: [task(2, 'Mine', 'OPEN', [], 'alice'), task(3, 'Theirs', 'OPEN', [], 'bob')],
    };

    const result = filterPinnedTree([initiative], '', false, [], () => false, ['alice']);

    expect(result).toHaveSize(1);
    expect(result[0].children.map((c) => c.number)).toEqual([2]);
  });

  it('the text filter still applies to a pinned entry', () => {
    const pinned = [task(1, 'Pinned thing')];

    expect(filterPinnedTree(pinned, 'no match', false)).toEqual([]);
  });

  it("a pinned initiative's children still respect the ship filter", () => {
    const initiative: TreeNode = {
      number: 1,
      title: 'Pinned initiative',
      kind: 'INITIATIVE',
      state: 'OPEN',
      hasActiveBranch: false,
      labels: [],
      author: '',
      children: [task(2, 'Open child', 'OPEN'), task(3, 'Closed child', 'CLOSED')],
    };

    const result = filterPinnedTree([initiative], '', true);

    expect(result[0].children.map((c) => c.number)).toEqual([2]);
  });

  it("a pinned initiative's children still respect the tag filter", () => {
    const initiative: TreeNode = {
      number: 1,
      title: 'Pinned initiative',
      kind: 'INITIATIVE',
      state: 'OPEN',
      hasActiveBranch: false,
      labels: [],
      author: '',
      children: [task(2, 'Bug', 'OPEN', ['bug']), task(3, 'Docs', 'OPEN', ['documentation'])],
    };

    const result = filterPinnedTree([initiative], '', false, ['bug']);

    expect(result[0].children.map((c) => c.number)).toEqual([2]);
  });

  it('an open agent session (#263) exempts a pinned entry from the text filter too', () => {
    const pinned = [task(1, 'No match here')];

    const result = filterPinnedTree(pinned, 'nope', false, [], () => true);

    expect(result).toEqual(pinned);
  });

  it("an open agent session (#263) exempts a pinned initiative's closed child from the ship filter", () => {
    const initiative: TreeNode = {
      number: 1,
      title: 'Pinned initiative',
      kind: 'INITIATIVE',
      state: 'OPEN',
      hasActiveBranch: false,
      labels: [],
      author: '',
      children: [task(2, 'Open child', 'OPEN'), task(3, 'Closed child, has agent session', 'CLOSED')],
    };

    const result = filterPinnedTree([initiative], '', true, [], () => true);

    expect(result[0].children.map((c) => c.number)).toEqual([2, 3]);
  });

  it('without an open agent session (#263), pinned text filtering behaves exactly as before', () => {
    const pinned = [task(1, 'Pinned thing')];

    expect(filterPinnedTree(pinned, 'no match', false, [], () => false)).toEqual([]);
  });
});
