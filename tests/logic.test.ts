import { describe, expect, it } from 'vitest';
import {
  BACKFILL_MAX_BETWEEN,
  MAX_HOLES,
  addReplacement,
  addTest,
  analyze,
  applyBackfill,
  correctTest,
  createState,
  planBackfill,
  type MutationResult,
  type State,
} from '../src/logic';

function must(r: MutationResult): State {
  if (!r.ok) throw new Error('预期改动被接受，实际被拒绝');
  return r.state;
}

describe('乐器登记', () => {
  it('最多登记 12 个音孔', () => {
    expect(() => createState(0)).toThrow();
    expect(() => createState(MAX_HOLES + 1)).toThrow();
    expect(createState(MAX_HOLES).holeCount).toBe(MAX_HOLES);
  });

  it('试漏至少要选一个孔，且孔号不能超范围', () => {
    const s = createState(6);
    expect(() => addTest(s, [], 'leak')).toThrow();
    expect(() => addTest(s, [7], 'leak')).toThrow();
    expect(() => addReplacement(s, 7)).toThrow();
  });
});

describe('试漏推断', () => {
  it('报不漏：组内每片在用垫必不漏', () => {
    const s = must(addTest(createState(12), [1, 2], 'noleak'));
    const a = analyze(s);
    expect(a.status[0]).toBe('clean');
    expect(a.status[1]).toBe('clean');
    expect(a.status[2]).toBe('unknown');
  });

  it('报漏：仅当组内其余垫都已知不漏时，剩下那片必漏', () => {
    let s = createState(12);
    s = must(addTest(s, [1, 2], 'leak'));
    expect(analyze(s).status[1]).toBe('unknown'); // 仅此一条无法定位
    s = must(addTest(s, [1], 'noleak'));
    const a = analyze(s);
    expect(a.status[0]).toBe('clean');
    expect(a.status[1]).toBe('mustLeak');
  });

  it('单孔报漏直接定位该片垫必漏', () => {
    const s = must(addTest(createState(12), [5], 'leak'));
    expect(analyze(s).status[4]).toBe('mustLeak');
  });
});

describe('换垫', () => {
  it('新垫状态未知，未换的垫状态不变，旧结论留在旧垫上', () => {
    let s = createState(12);
    s = must(addTest(s, [1, 2], 'leak')); // #1
    s = must(addTest(s, [1], 'noleak')); // #2 → 孔2 必漏
    expect(analyze(s).status[1]).toBe('mustLeak');
    s = must(addReplacement(s, 2)); // #3 孔2 换上第 2 片垫
    const a = analyze(s);
    expect(a.versions[1]).toBe(2);
    expect(a.status[1]).toBe('unknown'); // 新垫待查
    expect(a.status[0]).toBe('clean'); // 未换的垫状态不变
    // 旧垫的必漏结论仍挂在历史记录上（#1 当时约束的是 2#1）
    const rec1 = s.records[0];
    expect(rec1.kind).toBe('test');
    expect(a.testPads.get(rec1.id)).toEqual([
      { hole: 1, version: 1 },
      { hole: 2, version: 1 },
    ]);
  });

  it('换垫后的新试漏只约束新垫', () => {
    let s = createState(12);
    s = must(addTest(s, [2], 'leak')); // 旧垫必漏
    s = must(addReplacement(s, 2));
    s = must(addTest(s, [2], 'noleak')); // 新垫不漏
    const a = analyze(s);
    expect(a.status[1]).toBe('clean');
    expect(a.versions[1]).toBe(2);
  });
});

describe('更正试漏', () => {
  it('更正受测孔与结果后重新推断，记录位置不变', () => {
    let s = createState(12);
    s = must(addTest(s, [1, 2, 3], 'leak')); // #1
    s = must(addTest(s, [1], 'noleak')); // #2
    s = must(addTest(s, [2], 'noleak')); // #3 → 孔3 必漏
    expect(analyze(s).status[2]).toBe('mustLeak');
    // 把 #3 的受测孔从 {2} 更正为 {3}
    s = must(correctTest(s, 3, [3], 'noleak'));
    const a = analyze(s);
    expect(s.records.map((r) => r.id)).toEqual([1, 2, 3]); // 位置不变
    expect(a.status[2]).toBe('clean'); // 孔3 改为必不漏
    expect(a.status[1]).toBe('mustLeak'); // 孔2 转而必漏
  });

  it('更正结果（报不漏↔报漏）同样生效', () => {
    let s = createState(12);
    s = must(addTest(s, [1, 2], 'leak')); // #1
    s = must(addTest(s, [1], 'noleak')); // #2
    expect(analyze(s).status[1]).toBe('mustLeak');
    s = must(correctTest(s, 1, [1, 2], 'noleak')); // #1 改为报不漏
    const a = analyze(s);
    expect(a.status[0]).toBe('clean');
    expect(a.status[1]).toBe('clean');
  });
});

describe('矛盾处理', () => {
  it('追加与历史矛盾的试漏被拒绝，并给出报漏记录与不漏证明', () => {
    let s = createState(12);
    s = must(addTest(s, [1, 2], 'leak')); // #1 报漏
    s = must(addTest(s, [1], 'noleak')); // #2 → 孔2 必漏
    const r = addTest(s, [2], 'noleak'); // 与 #1 矛盾
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflict.leakRecord.id).toBe(1);
    expect(r.conflict.pads).toHaveLength(2);
    // 孔1 由 #2 证明不漏；孔2 由这条被拒绝的新记录（id=3）证明不漏
    expect(r.conflict.pads[0]).toEqual({ pad: { hole: 1, version: 1 }, provenBy: [2] });
    expect(r.conflict.pads[1]).toEqual({ pad: { hole: 2, version: 1 }, provenBy: [3] });
    // 原记录与结论保持不变
    expect(s.records).toHaveLength(2);
    expect(analyze(s).status[1]).toBe('mustLeak');
  });

  it('更正导致矛盾时拒绝更正，保留改动前的记录和结论', () => {
    let s = createState(12);
    s = must(addTest(s, [1, 2], 'leak')); // #1
    s = must(addTest(s, [1], 'noleak')); // #2
    s = must(addTest(s, [3, 4], 'noleak')); // #3
    const before = analyze(s);
    expect(before.status[1]).toBe('mustLeak');
    // 把 #3 的受测孔更正为 {2}：会使孔2 也被证明不漏，与 #1 报漏矛盾
    const r = correctTest(s, 3, [2], 'noleak');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflict.leakRecord.id).toBe(1);
    expect(r.conflict.pads.map((p) => p.pad.hole)).toEqual([1, 2]);
    expect(r.conflict.pads[1].provenBy).toEqual([3]); // 更正后的 #3
    // 保留改动前的记录和结论
    expect(s.records[2]).toMatchObject({ kind: 'test', holes: [3, 4], result: 'noleak' });
    const after = analyze(s);
    expect(after.status).toEqual(before.status);
  });
});

describe('纸单补录（planBackfill / applyBackfill）', () => {
  it('无换垫时所有空档的逐笔垫版本相同，归并为一种归属', () => {
    let s = createState(6);
    s = must(addTest(s, [1, 2], 'leak')); // #1 前边界
    s = must(addTest(s, [3], 'noleak')); // #2 中间旧记录
    s = must(addTest(s, [4], 'noleak')); // #3 后边界
    const plan = planBackfill(s, 1, 3, [{ holes: [5], result: 'noleak' }]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.groups).toHaveLength(1); // 两个空档但垫版本一致 → 同一种归属
    expect(plan.totalFeasible).toBe(2);
    expect(plan.groups[0].placements).toBe(2);
    expect(plan.groups[0].entries[0].pads).toEqual([{ hole: 5, version: 1 }]);
  });

  it('边界内含换垫时，换垫前后空档对应不同垫版本 → 多种归属', () => {
    let s = createState(6);
    s = must(addTest(s, [1], 'noleak')); // #1 前边界
    s = must(addReplacement(s, 2)); // #2 换垫（孔2：v1→v2）
    s = must(addTest(s, [3], 'noleak')); // #3 后边界
    const plan = planBackfill(s, 1, 3, [{ holes: [2], result: 'noleak' }]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.groups).toHaveLength(2);
    const versions = plan.groups.map((g) => g.entries[0].pads[0].version).sort();
    expect(versions).toEqual([1, 2]);
  });

  it('两笔可共用同一空档且保持纸单顺序', () => {
    let s = createState(6);
    s = must(addTest(s, [1], 'noleak')); // #1
    s = must(addTest(s, [2], 'noleak')); // #2
    const plan = planBackfill(s, 1, 2, [
      { holes: [3], result: 'noleak' },
      { holes: [4], result: 'noleak' },
    ]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    // 同一空档（两笔都在 gap 0）的插法应存在且两笔垫均为 v1
    const shared = plan.groups[0].representative.gaps;
    expect(shared.length).toBe(2);
    expect(shared[0]).toBeLessThanOrEqual(shared[1]);
    expect(plan.groups[0].entries.map((e) => e.pads[0].version)).toEqual([1, 1]);
  });

  it('所有插法都与旧记录矛盾时无解（0 个归属），原流水不变', () => {
    let s = createState(6);
    s = must(addTest(s, [5], 'noleak')); // #1 已证明孔5 第1片垫不漏
    s = must(addTest(s, [6], 'noleak')); // #2
    const beforeLen = s.records.length;
    // 纸单是孔5 单孔报漏：无论插在哪个空档，约束的都是 5#1，与 #1 直接矛盾
    const plan = planBackfill(s, 1, 2, [{ holes: [5], result: 'leak' }]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.groups).toHaveLength(0);
    expect(plan.totalFeasible).toBe(0);
    expect(s.records).toHaveLength(beforeLen); // 原流水保持不变
  });

  it('唯一归属确认保存：旧记录编号先后不变，新记录接编号，结论重算', () => {
    let s = createState(6);
    s = must(addTest(s, [1, 2], 'leak')); // #1
    s = must(addTest(s, [1], 'noleak')); // #2 → 孔2 必漏
    s = must(addTest(s, [3], 'noleak')); // #3
    const plan = planBackfill(s, 1, 3, [{ holes: [2], result: 'noleak' }]);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    // 该插法与 #1 报漏矛盾 → 应无解；换一个相容的纸单
    const plan2 = planBackfill(s, 1, 3, [{ holes: [4], result: 'noleak' }]);
    expect(plan2.ok).toBe(true);
    if (!plan2.ok) return;
    expect(plan2.groups).toHaveLength(1);
    const r = applyBackfill(s, 1, 3, [{ holes: [4], result: 'noleak' }], plan2.groups[0].representative.gaps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 旧记录编号与先后照旧（作为子序列），新记录编号接 nextId（#4）且落在边界之内
    const ids = r.state.records.map((rec) => rec.id);
    const oldIds = ids.filter((id) => id !== 4);
    expect(oldIds).toEqual([1, 2, 3]);
    expect(ids.indexOf(1)).toBeLessThan(ids.indexOf(4));
    expect(ids.indexOf(4)).toBeLessThan(ids.indexOf(3));
    const inserted = r.state.records.find((rec) => rec.id === 4)!;
    expect(inserted).toMatchObject({ kind: 'test', holes: [4], result: 'noleak' });
    // 在用垫结论重算：孔4 必不漏
    expect(r.analysis.status[3]).toBe('clean');
  });

  it('整批插入导致矛盾时 applyBackfill 拒绝并保留原状态', () => {
    let s = createState(6);
    s = must(addTest(s, [1, 2], 'leak')); // #1
    s = must(addTest(s, [1], 'noleak')); // #2 → 孔2 必漏
    s = must(addTest(s, [3], 'noleak')); // #3
    const r = applyBackfill(s, 1, 3, [{ holes: [2], result: 'noleak' }], [0]);
    expect(r.ok).toBe(false);
    expect(s.records).toHaveLength(3); // 原状态未被修改
  });

  it('边界之间旧记录超过 8 条、笔数超 4、边界顺序错都被拒绝', () => {
    let s = createState(12);
    for (let i = 0; i < 11; i++) s = must(addTest(s, [(i % 12) + 1], 'noleak'));
    // #1 与 #11 之间夹 9 条旧记录（#2..#10），超过 8 条上限
    const tooMany = planBackfill(s, 1, 11, [{ holes: [12], result: 'noleak' }]);
    expect(tooMany.ok).toBe(false);
    if (tooMany.ok) return;
    expect(tooMany.error).toContain(String(BACKFILL_MAX_BETWEEN));

    const badOrder = planBackfill(s, 3, 2, [{ holes: [1], result: 'noleak' }]);
    expect(badOrder.ok).toBe(false);

    const s2 = must(addTest(createState(6), [1], 'noleak'));
    const s3 = must(addTest(s2, [2], 'noleak'));
    const tooManyEntries = planBackfill(s3, 1, 2, [
      { holes: [1], result: 'leak' },
      { holes: [1], result: 'leak' },
      { holes: [1], result: 'leak' },
      { holes: [1], result: 'leak' },
      { holes: [1], result: 'leak' },
    ]);
    expect(tooManyEntries.ok).toBe(false);
  });
});
