import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';

function setup() {
  document.body.innerHTML = '<div id="app"></div>';
  const root = document.getElementById('app')!;
  createApp(root);
  return root;
}

function registerInstrument(root: HTMLElement, holes: number) {
  const select = root.querySelector<HTMLSelectElement>('#hole-count')!;
  select.value = String(holes);
  select.dispatchEvent(new Event('change'));
  root.querySelector<HTMLButtonElement>('#register-btn')!.click();
}

function setRadio(form: HTMLFormElement, name: string, value: string) {
  form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`).forEach((r) => {
    r.checked = r.value === value;
  });
}

function setHoles(form: HTMLFormElement, name: string, holes: number[]) {
  form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`).forEach((c) => {
    c.checked = holes.includes(Number(c.value));
  });
}

function submitTest(root: HTMLElement, holes: number[], result: 'leak' | 'noleak') {
  const form = root.querySelector<HTMLFormElement>('#test-form')!;
  setHoles(form, 'hole', holes);
  setRadio(form, 'result', result);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
}

function clickReplace(root: HTMLElement, hole: number) {
  root.querySelector<HTMLButtonElement>(`.replace-btn[data-hole="${hole}"]`)!.click();
}

function clickEdit(root: HTMLElement, id: number) {
  root.querySelector<HTMLButtonElement>(`.edit-btn[data-id="${id}"]`)!.click();
}

function submitEdit(root: HTMLElement, holes: number[], result: 'leak' | 'noleak') {
  const form = root.querySelector<HTMLFormElement>('.edit-form')!;
  setHoles(form, 'edit-hole', holes);
  setRadio(form, 'edit-result', result);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
}

function badgeOf(root: HTMLElement, hole: number): string {
  const card = root.querySelectorAll<HTMLElement>('.hole-card')[hole - 1];
  return card.querySelector('.badge')!.textContent!.trim();
}

function padVersionOf(root: HTMLElement, hole: number): string {
  const card = root.querySelectorAll<HTMLElement>('.hole-card')[hole - 1];
  return card.querySelector('.pad-ver')!.textContent!.trim();
}

function recordTexts(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.records .rec')).map((li) => li.textContent!.trim());
}

function setSelect(root: HTMLElement, id: string, value: string) {
  const select = root.querySelector<HTMLSelectElement>(id)!;
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

function setBfHoles(root: HTMLElement, rowIdx: number, holes: number[]) {
  const fieldset = root.querySelector<HTMLFieldSetElement>(`.bf-row[data-row="${rowIdx}"]`)!;
  fieldset.querySelectorAll<HTMLInputElement>(`input[name="bf-hole-${rowIdx}"]`).forEach((c) => {
    c.checked = holes.includes(Number(c.value));
  });
  fieldset.dispatchEvent(new Event('change', { bubbles: true }));
}

function setBfResult(root: HTMLElement, rowIdx: number, result: 'leak' | 'noleak') {
  const fieldset = root.querySelector<HTMLFieldSetElement>(`.bf-row[data-row="${rowIdx}"]`)!;
  fieldset.querySelectorAll<HTMLInputElement>(`input[name="bf-result-${rowIdx}"]`).forEach((r) => {
    r.checked = r.value === result;
  });
  fieldset.dispatchEvent(new Event('change', { bubbles: true }));
}

function checkBackfill(root: HTMLElement) {
  root.querySelector<HTMLButtonElement>('#bf-check')!.click();
}

function confirmBackfill(root: HTMLElement) {
  root.querySelector<HTMLButtonElement>('#bf-confirm')!.click();
}

beforeEach(() => {
  localStorage.clear();
});

describe('换垫操作（界面实测）', () => {
  it('换垫后在用垫变为新垫且待查，未换的垫状态不变', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1, 2], 'leak'); // #1
    expect(badgeOf(root, 1)).toBe('待查');
    expect(badgeOf(root, 2)).toBe('待查');
    submitTest(root, [1], 'noleak'); // #2 → 孔2 必漏
    expect(badgeOf(root, 1)).toBe('必不漏');
    expect(badgeOf(root, 2)).toBe('必漏');

    clickReplace(root, 2); // #3 换垫
    expect(padVersionOf(root, 2)).toBe('第 2 片垫');
    expect(badgeOf(root, 2)).toBe('待查'); // 新垫状态未知
    expect(badgeOf(root, 1)).toBe('必不漏'); // 未换的垫状态不变
    expect(recordTexts(root)).toHaveLength(3);
    expect(recordTexts(root)[2]).toContain('#3 换垫');
    expect(recordTexts(root)[2]).toContain('第 1 片 → 第 2 片');

    submitTest(root, [2], 'noleak'); // #4 约束新垫
    expect(badgeOf(root, 2)).toBe('必不漏');
  });
});

describe('更正试漏操作（界面实测）', () => {
  it('更正受测孔后重新推断在用垫状态', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1, 2, 3], 'leak'); // #1
    submitTest(root, [1], 'noleak'); // #2
    submitTest(root, [2], 'noleak'); // #3 → 孔3 必漏
    expect(badgeOf(root, 3)).toBe('必漏');

    clickEdit(root, 3);
    expect(root.querySelector('.edit-form')).not.toBeNull();
    submitEdit(root, [3], 'noleak'); // #3 受测孔 {2}→{3}

    expect(badgeOf(root, 3)).toBe('必不漏');
    expect(badgeOf(root, 2)).toBe('必漏');
    expect(recordTexts(root)).toHaveLength(3);
    expect(recordTexts(root)[2]).toContain('受测孔：3');
  });

  it('更正导致矛盾时拒绝改动，列出报漏记录与不漏证明，保留原记录和结论', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1, 2], 'leak'); // #1
    submitTest(root, [1], 'noleak'); // #2 → 孔2 必漏
    submitTest(root, [3, 4], 'noleak'); // #3
    expect(badgeOf(root, 2)).toBe('必漏');

    // 把 #3 的受测孔更正为 {2} → 孔2 也被证明不漏，与 #1 报漏矛盾
    clickEdit(root, 3);
    submitEdit(root, [2], 'noleak');

    const conflict = root.querySelector<HTMLElement>('#conflict-panel');
    expect(conflict).not.toBeNull();
    expect(conflict!.textContent).toContain('改动未生效');
    expect(conflict!.textContent).toContain('已保留改动前的记录和结论');
    expect(conflict!.textContent).toContain('报漏记录：#1 试漏');
    expect(conflict!.textContent).toContain('孔 1 第 1 片垫 ← 试漏 #2（报不漏）');
    expect(conflict!.textContent).toContain('孔 2 第 1 片垫 ← 试漏 #3（报不漏）');

    // 原记录与结论保持不变
    expect(recordTexts(root)).toHaveLength(3);
    expect(recordTexts(root)[2]).toContain('受测孔：3、4');
    expect(recordTexts(root)[2]).toContain('报不漏');
    expect(badgeOf(root, 2)).toBe('必漏');
    expect(badgeOf(root, 1)).toBe('必不漏');

    // 关闭提示后仍可继续操作
    root.querySelector<HTMLButtonElement>('#dismiss-conflict')!.click();
    expect(root.querySelector('#conflict-panel')).toBeNull();
  });

  it('追加与历史矛盾的报漏同样被拒绝', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [4], 'noleak'); // #1
    submitTest(root, [4], 'leak'); // 与 #1 矛盾，应被拒绝
    expect(root.querySelector('#conflict-panel')).not.toBeNull();
    expect(recordTexts(root)).toHaveLength(1);
    expect(badgeOf(root, 4)).toBe('必不漏');
  });
});

describe('乐器登记（界面）', () => {
  it('载入演示数据：含换垫记录，在用垫状态符合推断', () => {
    const root = setup();
    root.querySelector<HTMLButtonElement>('#demo-btn')!.click();
    expect(recordTexts(root)).toHaveLength(5);
    expect(recordTexts(root)[3]).toContain('#4 换垫');
    expect(padVersionOf(root, 4)).toBe('第 2 片垫');
    expect(badgeOf(root, 1)).toBe('必不漏');
    expect(badgeOf(root, 4)).toBe('必不漏'); // 新垫被 #5 证明不漏
    expect(badgeOf(root, 6)).toBe('待查');
  });

  it('音孔数量可选 1–12，重新登记需二次确认并清空记录', () => {
    const root = setup();
    registerInstrument(root, 12);
    expect(root.querySelectorAll('.hole-card').length).toBe(12);
    submitTest(root, [1], 'noleak');
    expect(recordTexts(root)).toHaveLength(1);

    registerInstrument(root, 6); // 第一次点击：仅提示确认
    expect(recordTexts(root)).toHaveLength(1);
    root.querySelector<HTMLButtonElement>('#register-btn')!.click(); // 第二次：确认重置
    expect(root.querySelectorAll('.hole-card').length).toBe(6);
    expect(recordTexts(root)).toHaveLength(0);
  });
});

describe('纸单补录（界面实测）', () => {
  it('唯一归属：核对→确认，整批插入边界内，旧记录编号先后不变并刷新可查', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1, 2], 'leak'); // #1 前边界
    submitTest(root, [3], 'noleak'); // #2 中间
    submitTest(root, [4], 'noleak'); // #3 后边界

    setSelect(root, '#bf-boundary-a', '1');
    setSelect(root, '#bf-boundary-b', '3');
    setBfHoles(root, 0, [5]);
    setBfResult(root, 0, 'noleak');
    checkBackfill(root);

    const result = root.querySelector<HTMLElement>('#bf-result')!;
    expect(result.textContent).toContain('恰好一种归属');
    expect(result.textContent).toContain('5#1');
    confirmBackfill(root);

    // 新记录 #4 落在 #1 与 #3 之间；旧记录编号与先后照旧
    const ids = recordTexts(root).map((t) => Number(t.match(/#(\d+)/)![1]));
    expect(ids.filter((id) => id !== 4)).toEqual([1, 2, 3]);
    expect(ids.indexOf(1)).toBeLessThan(ids.indexOf(4));
    expect(ids.indexOf(4)).toBeLessThan(ids.indexOf(3));
    expect(recordTexts(root).some((t) => t.includes('#4 试漏') && t.includes('受测孔：5'))).toBe(true);
    expect(badgeOf(root, 5)).toBe('必不漏'); // 在用垫结论已重算
    expect(root.querySelector('#message')!.textContent).toContain('补录成功');

    // 刷新后仍能查到补记结果（localStorage 持久化）
    const root2 = setup();
    const ids2 = recordTexts(root2).map((t) => Number(t.match(/#(\d+)/)![1]));
    expect(ids2).toContain(4);
    expect(badgeOf(root2, 5)).toBe('必不漏');
  });

  it('多归属：列出两套逐笔归属且不允许确认，原流水不变', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1], 'noleak'); // #1 前边界
    clickReplace(root, 2); // #2 换垫（孔2 v1→v2）
    submitTest(root, [3], 'noleak'); // #3 后边界

    setSelect(root, '#bf-boundary-a', '1');
    setSelect(root, '#bf-boundary-b', '3');
    setBfHoles(root, 0, [2]);
    setBfResult(root, 0, 'noleak');
    checkBackfill(root);

    const result = root.querySelector<HTMLElement>('#bf-result')!;
    expect(result.textContent).toContain('种归属');
    expect(result.textContent).toContain('2#1');
    expect(result.textContent).toContain('2#2');
    expect(root.querySelector('#bf-confirm')).toBeNull(); // 多归属不允许确认
    expect(recordTexts(root)).toHaveLength(3); // 原流水不变
  });

  it('无解：提示且保留原流水与表单', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [5], 'noleak'); // #1
    submitTest(root, [6], 'noleak'); // #2

    setSelect(root, '#bf-boundary-a', '1');
    setSelect(root, '#bf-boundary-b', '2');
    setBfHoles(root, 0, [5]);
    setBfResult(root, 0, 'leak'); // 与 #1 矛盾，任何空档都无解
    checkBackfill(root);

    expect(root.querySelector<HTMLElement>('#bf-result')!.textContent).toContain('无解');
    expect(root.querySelector('#bf-confirm')).toBeNull();
    expect(recordTexts(root)).toHaveLength(2);
    // 表单保留
    expect(root.querySelector<HTMLInputElement>('.bf-row[data-row="0"] input[value="5"]')!.checked).toBe(true);
  });

  it('核对后本页又保存流水改动：表单保留、确认失效，重新核对后才能确认', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1, 2], 'leak'); // #1
    submitTest(root, [3], 'noleak'); // #2
    submitTest(root, [4], 'noleak'); // #3

    setSelect(root, '#bf-boundary-a', '1');
    setSelect(root, '#bf-boundary-b', '3');
    setBfHoles(root, 0, [5]);
    setBfResult(root, 0, 'noleak');
    checkBackfill(root);
    expect(root.querySelector('#bf-confirm')).not.toBeNull();

    // 核对后又追加一条试漏（本页流水改动）
    submitTest(root, [6], 'noleak'); // #4

    expect(root.querySelector('#bf-stale-note')!.textContent).toContain('重新核对');
    expect(root.querySelector('#bf-confirm')).toBeNull();
    // 表单内容仍在
    expect(root.querySelector<HTMLSelectElement>('#bf-boundary-a')!.value).toBe('1');
    expect(root.querySelector<HTMLInputElement>('.bf-row[data-row="0"] input[value="5"]')!.checked).toBe(true);

    // 重新核对后恢复可确认
    setSelect(root, '#bf-boundary-b', '4');
    checkBackfill(root);
    expect(root.querySelector('#bf-confirm')).not.toBeNull();
    confirmBackfill(root);
    expect(recordTexts(root).some((t) => t.includes('受测孔：5'))).toBe(true);
  });

  it('写入失败：保留原流水与补录表单，给出提示', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1, 2], 'leak');
    submitTest(root, [3], 'noleak');
    submitTest(root, [4], 'noleak');

    setSelect(root, '#bf-boundary-a', '1');
    setSelect(root, '#bf-boundary-b', '3');
    setBfHoles(root, 0, [5]);
    setBfResult(root, 0, 'noleak');
    checkBackfill(root);

    const before = recordTexts(root);
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('存储已满');
    });
    confirmBackfill(root);
    spy.mockRestore();

    expect(root.querySelector('#message')!.textContent).toContain('写入失败');
    expect(recordTexts(root)).toEqual(before); // 原流水保留
    // 表单保留，仍可重新核对确认
    expect(root.querySelector<HTMLInputElement>('.bf-row[data-row="0"] input[value="5"]')!.checked).toBe(true);
    checkBackfill(root);
    expect(root.querySelector('#bf-confirm')).not.toBeNull();
  });

  it('边界之间超过 8 条旧记录时拒绝核对并提示', () => {
    const root = setup();
    registerInstrument(root, 12);
    for (let i = 1; i <= 11; i++) submitTest(root, [((i - 1) % 12) + 1], 'noleak');

    setSelect(root, '#bf-boundary-a', '1');
    setSelect(root, '#bf-boundary-b', '11'); // 中间夹 9 条
    setBfHoles(root, 0, [12]);
    setBfResult(root, 0, 'noleak');
    checkBackfill(root);

    expect(root.querySelector('#message')!.textContent).toContain('最多允许 8 条');
    expect(root.querySelector('#bf-result')).toBeNull();
    expect(recordTexts(root)).toHaveLength(11);
  });

  it('整批补录试算矛盾时拒绝保存并展示矛盾证据，原流水与表单保留', () => {
    const root = setup();
    registerInstrument(root, 8);
    submitTest(root, [1, 2], 'leak'); // #1 报漏
    submitTest(root, [1], 'noleak'); // #2 → 孔2 必漏
    // #3 先给孔3 不漏，使补录「孔2 不漏」在任何空档都与 #1 矛盾
    submitTest(root, [3], 'noleak');

    setSelect(root, '#bf-boundary-a', '1');
    setSelect(root, '#bf-boundary-b', '3');
    setBfHoles(root, 0, [2]);
    setBfResult(root, 0, 'noleak');
    checkBackfill(root);
    // 核对阶段即判无解
    expect(root.querySelector<HTMLElement>('#bf-result')!.textContent).toContain('无解');
    expect(root.querySelector('#bf-confirm')).toBeNull();
    expect(recordTexts(root)).toHaveLength(3);
    expect(root.querySelector<HTMLInputElement>('.bf-row[data-row="0"] input[value="2"]')!.checked).toBe(true);
  });
});
