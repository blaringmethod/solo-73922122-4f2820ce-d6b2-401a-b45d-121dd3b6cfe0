import {
  BACKFILL_MAX_ENTRIES,
  MAX_HOLES,
  STATUS_LABEL,
  addReplacement,
  addTest,
  analyze,
  applyBackfill,
  correctTest,
  createState,
  gapLabel,
  planBackfill,
  type Analysis,
  type AnyRecord,
  type BackfillEntry,
  type BackfillGroup,
  type Contradiction,
  type MutationResult,
  type PadRef,
  type State,
  type TestRecord,
  type TestResult,
} from './logic';

const STORAGE_KEY = 'woodwind-leak-state-v1';
const BACKFILL_ROWS = BACKFILL_MAX_ENTRIES;

interface BackfillRow {
  holes: number[];
  result: TestResult;
}

interface BackfillDraft {
  boundaryAId: number | '';
  boundaryBId: number | '';
  rows: BackfillRow[];
  /** 最近一次核对结果；流水发生改动后置为 null，要求重新核对 */
  plan: Extract<ReturnType<typeof planBackfill>, { ok: true }> | null;
  /** 核对时的流水快照签名；与当前不一致说明核对后流水又被改动 */
  signature: string | null;
  stale: boolean;
}

interface Ui {
  state: State;
  analysis: Analysis;
  editingId: number | null;
  conflict: Contradiction | null;
  message: string | null;
  confirming: 'reset' | 'clear' | 'demo' | null;
  /** 登记下拉框当前选中的孔数（重渲染不丢失用户选择） */
  holeCountChoice: number;
  /** 纸单补录表单（核对/保存期间都保留） */
  backfill: BackfillDraft;
}

const fmtHoles = (holes: number[]): string => holes.join('、');
const fmtPads = (pads: PadRef[]): string => pads.map((p) => `${p.hole}#${p.version}`).join('、');
const resultLabel = (r: TestResult): string => (r === 'leak' ? '报漏' : '报不漏');

/** 流水快照签名：记录顺序与内容变化都会变，用于判定补录核对是否过期 */
function stateSignature(s: State): string {
  return JSON.stringify({ holeCount: s.holeCount, nextId: s.nextId, records: s.records });
}

function emptyBackfillDraft(): BackfillDraft {
  return {
    boundaryAId: '',
    boundaryBId: '',
    rows: Array.from({ length: BACKFILL_ROWS }, () => ({ holes: [], result: 'leak' })),
    plan: null,
    signature: null,
    stale: false,
  };
}

function load(): State | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as State;
    if (!Number.isInteger(s.holeCount) || s.holeCount < 1 || s.holeCount > MAX_HOLES) return null;
    if (!Array.isArray(s.records) || !Number.isInteger(s.nextId)) return null;
    return s;
  } catch {
    return null;
  }
}

export function createApp(root: HTMLElement): { getState: () => State } {
  const initial = load() ?? createState(MAX_HOLES);
  const ui: Ui = {
    state: initial,
    analysis: analyze(initial),
    editingId: null,
    conflict: null,
    message: null,
    confirming: null,
    holeCountChoice: initial.holeCount,
    backfill: emptyBackfillDraft(),
  };

  function persist(): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ui.state));
  }

  /** 本页流水发生改动后，补录核对结论作废（表单保留），须重新核对才能确认 */
  function invalidateBackfill(): void {
    if (ui.backfill.plan) ui.backfill.stale = true;
    ui.backfill.plan = null;
    ui.backfill.signature = null;
  }

  /** 所有改动统一走这里：成功则落库重渲染，矛盾则保留原状并展示证据 */
  function dispatch(fn: () => MutationResult): void {
    ui.confirming = null;
    try {
      const r = fn();
      if (r.ok) {
        ui.state = r.state;
        ui.analysis = r.analysis;
        ui.conflict = null;
        ui.message = null;
        ui.editingId = null;
        persist();
        invalidateBackfill();
      } else {
        ui.conflict = r.conflict;
        ui.message = null;
        ui.editingId = null;
      }
    } catch (e) {
      ui.message = (e as Error).message;
    }
    render();
  }

  function loadDemo(): void {
    let s = createState(MAX_HOLES);
    const steps: Array<() => MutationResult> = [
      () => addTest(s, [1, 2, 3, 4], 'leak'),
      () => addTest(s, [1, 2], 'noleak'),
      () => addTest(s, [3], 'noleak'),
      () => addReplacement(s, 4),
      () => addTest(s, [4, 5], 'noleak'),
    ];
    for (const step of steps) {
      const r = step();
      if (!r.ok) {
        ui.message = '演示数据内部矛盾（不应发生）';
        render();
        return;
      }
      s = r.state;
    }
    ui.state = s;
    ui.analysis = analyze(s);
    ui.editingId = null;
    ui.conflict = null;
    ui.message = '已载入演示数据：含报漏、报不漏、换垫，可继续试漏或更正。';
    ui.confirming = null;
    ui.holeCountChoice = s.holeCount;
    ui.backfill = emptyBackfillDraft();
    persist();
    render();
  }

  // ---------- 渲染 ----------

  function holePicker(name: string, checked: Set<number>): string {
    const boxes: string[] = [];
    for (let h = 1; h <= ui.state.holeCount; h++) {
      const c = checked.has(h) ? ' checked' : '';
      boxes.push(`<label class="hole-opt"><input type="checkbox" name="${name}" value="${h}"${c}/> 孔 ${h}</label>`);
    }
    return boxes.join('');
  }

  function renderBoard(): string {
    const cards: string[] = [];
    for (let h = 1; h <= ui.state.holeCount; h++) {
      const st = ui.analysis.status[h - 1];
      const basis = ui.analysis.statusBasis[h - 1];
      const basisText = basis.length > 0 ? `依据：记录 ${basis.map((i) => `#${i}`).join('、')}` : '暂无试漏约束';
      cards.push(`
        <div class="hole-card st-${st}">
          <div class="hole-name">孔 ${h}</div>
          <div class="pad-ver">第 ${ui.analysis.versions[h - 1]} 片垫</div>
          <div class="badge badge-${st}">${STATUS_LABEL[st]}</div>
          <div class="basis">${basisText}</div>
          <button type="button" class="replace-btn" data-hole="${h}">换垫</button>
        </div>`);
    }
    return cards.join('');
  }

  function renderTestRecord(rec: TestRecord): string {
    const pads = ui.analysis.testPads.get(rec.id) ?? [];
    if (ui.editingId === rec.id) {
      const checked = new Set(rec.holes);
      return `
        <li class="rec editing" data-id="${rec.id}">
          <form class="edit-form" data-id="${rec.id}">
            <div class="rec-head">#${rec.id} 更正试漏</div>
            <div class="hole-picker">${holePicker('edit-hole', checked)}</div>
            <div class="result-picker">
              <label><input type="radio" name="edit-result" value="leak"${rec.result === 'leak' ? ' checked' : ''}/> 报漏</label>
              <label><input type="radio" name="edit-result" value="noleak"${rec.result === 'noleak' ? ' checked' : ''}/> 报不漏</label>
            </div>
            <button type="submit">保存更正</button>
            <button type="button" class="cancel-edit">取消</button>
          </form>
        </li>`;
    }
    return `
      <li class="rec rec-test" data-id="${rec.id}">
        <span class="rec-head">#${rec.id} 试漏</span>
        ｜受测孔：${fmtHoles(rec.holes)}
        ｜结果：<strong>${resultLabel(rec.result)}</strong>
        ｜当时垫：${fmtPads(pads)}
        <button type="button" class="edit-btn" data-id="${rec.id}">更正</button>
      </li>`;
  }

  function renderRecord(rec: AnyRecord): string {
    if (rec.kind === 'replace') {
      return `
        <li class="rec rec-replace" data-id="${rec.id}">
          <span class="rec-head">#${rec.id} 换垫</span>
          ｜孔 ${rec.hole} ｜第 ${rec.fromVersion} 片 → 第 ${rec.toVersion} 片（新垫状态未知）
        </li>`;
    }
    return renderTestRecord(rec);
  }

  function renderConflict(c: Contradiction): string {
    const rec = c.leakRecord;
    const rows = c.pads
      .map(
        (p) =>
          `<li>孔 ${p.pad.hole} 第 ${p.pad.version} 片垫 ← ${p.provenBy
            .map((id) => `试漏 #${id}（报不漏）`)
            .join('、')}</li>`,
      )
      .join('');
    // 报漏记录当时约束的垫版本：从矛盾证据本身取
    const padList = c.pads.map((p) => `${p.pad.hole}#${p.pad.version}`).join('、');
    return `
      <section class="panel conflict" id="conflict-panel">
        <h2>⚠ 改动未生效：与历史记录矛盾</h2>
        <p>已保留改动前的记录和结论。矛盾证据：</p>
        <p class="conflict-leak">报漏记录：#${rec.id} 试漏 ｜ 受测孔：${fmtHoles(rec.holes)} ｜ 结果：报漏 ｜ 当时垫：${padList}</p>
        <p>该组每片垫均被证明不漏：</p>
        <ul>${rows}</ul>
        <button type="button" id="dismiss-conflict">知道了</button>
      </section>`;
  }

  // ---------- 纸单补录 ----------

  function recordOptions(selected: number | ''): string {
    const opts = ['<option value="">请选择流水编号…</option>'];
    for (const rec of ui.state.records) {
      const label =
        rec.kind === 'replace'
          ? `#${rec.id} 换垫（孔 ${rec.hole}）`
          : `#${rec.id} 试漏（${fmtHoles(rec.holes)}，${resultLabel(rec.result)}）`;
      opts.push(`<option value="${rec.id}"${rec.id === selected ? ' selected' : ''}>${label}</option>`);
    }
    return opts.join('');
  }

  function backfillHolePicker(rowIdx: number, checked: Set<number>): string {
    const boxes: string[] = [];
    for (let h = 1; h <= ui.state.holeCount; h++) {
      const c = checked.has(h) ? ' checked' : '';
      boxes.push(
        `<label class="hole-opt"><input type="checkbox" name="bf-hole-${rowIdx}" value="${h}"${c}/> 孔 ${h}</label>`,
      );
    }
    return boxes.join('');
  }

  function renderBackfillRows(): string {
    return ui.backfill.rows
      .map((row, i) => {
        const checked = new Set(row.holes);
        return `
          <fieldset class="bf-row" data-row="${i}">
            <legend>纸单第 ${i + 1} 笔${i === 0 ? '（至少填写一笔，按纸单顺序连续填写）' : ''}</legend>
            <div class="hole-picker">${backfillHolePicker(i, checked)}</div>
            <div class="result-picker">
              <label><input type="radio" name="bf-result-${i}" value="leak"${row.result === 'leak' ? ' checked' : ''}/> 报漏</label>
              <label><input type="radio" name="bf-result-${i}" value="noleak"${row.result === 'noleak' ? ' checked' : ''}/> 报不漏</label>
            </div>
          </fieldset>`;
      })
      .join('');
  }

  function renderBackfillGroup(group: BackfillGroup, title: string): string {
    const aId = ui.backfill.boundaryAId as number;
    const lines = group.entries
      .map((a) => {
        const gapText = gapLabel(ui.state, aId, a.gap);
        return `
          <li>第 ${a.order} 笔：受测孔 ${fmtHoles(a.holes)}（${resultLabel(a.result)}）
            ｜对应垫 ${fmtPads(a.pads)}｜空档：${gapText}</li>`;
      })
      .join('');
    const extra = group.placements > 1 ? `（同归属共 ${group.placements} 套可行位置，展示其中一套）` : '';
    return `
      <div class="bf-group">
        <h4>${title}${extra}</h4>
        <ul>${lines}</ul>
      </div>`;
  }

  function renderBackfillResult(): string {
    const bf = ui.backfill;
    if (bf.stale) {
      return `
        <div class="message bf-stale" id="bf-stale-note">
          核对之后本页流水又保存过改动，补录表单已保留；请重新核对后才能确认。
        </div>`;
    }
    if (!bf.plan) return '';
    const groups = bf.plan.groups;
    if (groups.length === 0) {
      return `
        <div class="message bf-none" id="bf-result">
          无解：边界内所有插法都会与全部旧记录产生矛盾，原流水保持不变。
        </div>`;
    }
    if (groups.length > 1) {
      const shown = groups.slice(0, 2);
      return `
        <div class="message bf-multi" id="bf-result">
          存在 ${groups.length} 种归属（逐笔垫版本不同），不能确认补录；下面列出两套可行的逐笔归属，原流水保持不变。
          ${shown.map((g, i) => renderBackfillGroup(g, `归属 ${i + 1}`)).join('')}
        </div>`;
    }
    const g = groups[0];
    return `
      <div class="message bf-unique" id="bf-result">
        恰好一种归属，可以确认补录（可行位置 ${g.placements} 套，按其中一套整批保存；旧记录编号与先后不变）。
        ${renderBackfillGroup(g, '唯一归属')}
        <button type="button" id="bf-confirm">确认并整批保存</button>
      </div>`;
  }

  function renderBackfillPanel(): string {
    const bf = ui.backfill;
    const disabled = ui.state.records.length < 2 ? ' disabled' : '';
    return `
      <section class="panel" id="backfill-panel">
        <h2>纸单补录（整批插入两条旧流水之间）</h2>
        <p class="sub">选择前后两条旧流水作边界（中间最多夹 8 条旧记录），按纸单顺序填 1–4 笔试漏；先核对可行插法，恰好一种归属才允许确认。</p>
        <div class="row bf-boundaries">
          <label>前边界
            <select id="bf-boundary-a"${disabled}>${recordOptions(bf.boundaryAId)}</select>
          </label>
          <label>后边界
            <select id="bf-boundary-b"${disabled}>${recordOptions(bf.boundaryBId)}</select>
          </label>
          <button type="button" id="bf-check"${disabled}>核对可行插法</button>
        </div>
        ${renderBackfillRows()}
        <div id="bf-plan-out">${renderBackfillResult()}</div>
      </section>`;
  }

  function render(): void {
    const s = ui.state;
    const holeOptions = Array.from({ length: MAX_HOLES }, (_, i) => i + 1)
      .map((n) => `<option value="${n}"${n === ui.holeCountChoice ? ' selected' : ''}>${n}</option>`)
      .join('');

    const registerLabel =
      ui.confirming === 'reset' ? '确认重置：清空全部记录' : s.records.length > 0 ? '重新登记（将清空记录）' : '登记乐器';
    const clearLabel = ui.confirming === 'clear' ? '确认清空全部记录' : '清空记录';
    const demoLabel = ui.confirming === 'demo' ? '确认覆盖：载入演示数据' : '载入演示数据';

    root.innerHTML = `
      <header>
        <h1>木管检漏记录台</h1>
        <p class="sub">夹具封住未测音孔后分组试漏：报漏＝组内至少一片键垫漏气，报不漏＝全组不漏。跟踪换垫与更正，推断在用垫状态。</p>
      </header>

      <section class="panel">
        <h2>乐器登记</h2>
        <div class="row">
          <label>音孔数量（最多 ${MAX_HOLES} 个）
            <select id="hole-count">${holeOptions}</select>
          </label>
          <button type="button" id="register-btn">${registerLabel}</button>
          <button type="button" id="demo-btn">${demoLabel}</button>
          <button type="button" id="clear-btn">${clearLabel}</button>
        </div>
      </section>

      ${ui.message ? `<div class="message" id="message">${ui.message}</div>` : ''}
      ${ui.conflict ? renderConflict(ui.conflict) : ''}

      <section class="panel">
        <h2>在用垫状态</h2>
        <p class="legend">
          <span class="badge badge-mustLeak">必漏</span>
          <span class="badge badge-clean">必不漏</span>
          <span class="badge badge-unknown">待查</span>
        </p>
        <div class="board">${renderBoard()}</div>
      </section>

      <section class="panel">
        <h2>登记试漏</h2>
        <form id="test-form">
          <div class="hole-picker">${holePicker('hole', new Set())}</div>
          <div class="result-picker">
            <label><input type="radio" name="result" value="leak" checked/> 报漏（组内至少一片垫漏气）</label>
            <label><input type="radio" name="result" value="noleak"/> 报不漏（全组不漏）</label>
          </div>
          <button type="submit">追加试漏记录</button>
        </form>
      </section>

      ${renderBackfillPanel()}

      <section class="panel">
        <h2>记录（按时间顺序，共 ${s.records.length} 条）</h2>
        ${s.records.length === 0 ? '<p class="empty">暂无记录。</p>' : `<ol class="records">${s.records.map(renderRecord).join('')}</ol>`}
      </section>

      <footer>每条试漏只约束当时装着的垫；未换的垫状态不变，新换的垫状态未知。</footer>
    `;

    bind();
  }

  // ---------- 事件 ----------

  function selectedHoles(form: HTMLFormElement, name: string): number[] {
    return Array.from(form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)).map((i) =>
      Number(i.value),
    );
  }

  function bind(): void {
    root.querySelector<HTMLSelectElement>('#hole-count')!.addEventListener('change', (e) => {
      ui.holeCountChoice = Number((e.currentTarget as HTMLSelectElement).value);
    });

    root.querySelector<HTMLButtonElement>('#register-btn')!.addEventListener('click', () => {
      const count = ui.holeCountChoice;
      if (ui.state.records.length > 0 && ui.confirming !== 'reset') {
        ui.confirming = 'reset';
        ui.message = '重新登记将清空全部试漏与换垫记录，再次点击确认。';
        render();
        return;
      }
      ui.state = createState(count);
      ui.analysis = analyze(ui.state);
      ui.editingId = null;
      ui.conflict = null;
      ui.message = `已登记 ${count} 孔乐器。`;
      ui.confirming = null;
      ui.holeCountChoice = count;
      ui.backfill = emptyBackfillDraft();
      persist();
      render();
    });

    root.querySelector<HTMLButtonElement>('#clear-btn')!.addEventListener('click', () => {
      if (ui.state.records.length > 0 && ui.confirming !== 'clear') {
        ui.confirming = 'clear';
        ui.message = '将清空全部试漏与换垫记录，再次点击确认。';
        render();
        return;
      }
      ui.state = createState(ui.state.holeCount);
      ui.analysis = analyze(ui.state);
      ui.editingId = null;
      ui.conflict = null;
      ui.message = '记录已清空。';
      ui.confirming = null;
      ui.holeCountChoice = ui.state.holeCount;
      ui.backfill = emptyBackfillDraft();
      persist();
      render();
    });

    root.querySelector<HTMLButtonElement>('#demo-btn')!.addEventListener('click', () => {
      if (ui.state.records.length > 0 && ui.confirming !== 'demo') {
        ui.confirming = 'demo';
        ui.message = '载入演示数据将覆盖当前记录，再次点击确认。';
        render();
        return;
      }
      loadDemo();
    });

    root.querySelectorAll<HTMLButtonElement>('.replace-btn').forEach((btn) => {
      btn.addEventListener('click', () => dispatch(() => addReplacement(ui.state, Number(btn.dataset.hole))));
    });

    root.querySelector<HTMLFormElement>('#test-form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const holes = selectedHoles(form, 'hole');
      const result = (form.querySelector<HTMLInputElement>('input[name="result"]:checked')?.value ??
        'leak') as TestResult;
      dispatch(() => addTest(ui.state, holes, result));
    });

    root.querySelectorAll<HTMLButtonElement>('.edit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.editingId = Number(btn.dataset.id);
        ui.conflict = null;
        ui.message = null;
        ui.confirming = null;
        render();
      });
    });

    root.querySelectorAll<HTMLFormElement>('.edit-form').forEach((form) => {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const id = Number(form.dataset.id);
        const holes = selectedHoles(form, 'edit-hole');
        const result = (form.querySelector<HTMLInputElement>('input[name="edit-result"]:checked')?.value ??
          'leak') as TestResult;
        dispatch(() => correctTest(ui.state, id, holes, result));
      });
    });

    root.querySelectorAll<HTMLButtonElement>('.cancel-edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.editingId = null;
        render();
      });
    });

    // ---------- 纸单补录 ----------

    function readRow(rowIdx: number): BackfillRow {
      const fieldset = root.querySelector<HTMLFieldSetElement>(`.bf-row[data-row="${rowIdx}"]`)!;
      const holes = Array.from(
        fieldset.querySelectorAll<HTMLInputElement>(`input[name="bf-hole-${rowIdx}"]:checked`),
      ).map((i) => Number(i.value));
      const result = (fieldset.querySelector<HTMLInputElement>(`input[name="bf-result-${rowIdx}"]:checked`)?.value ??
        'leak') as TestResult;
      return { holes, result };
    }

    /** 收集连续填写的纸单笔：遇到第一行空行即截止，其后必须也为空 */
    function collectEntries(): { entries: BackfillEntry[]; error: string | null } {
      const rows = ui.backfill.rows.map((_, i) => readRow(i));
      const filled = rows.filter((r) => r.holes.length > 0);
      if (filled.length === 0) return { entries: [], error: '请按纸单顺序至少填写一笔受测孔与结果' };
      const firstEmpty = rows.findIndex((r) => r.holes.length === 0);
      if (firstEmpty >= 0 && rows.slice(firstEmpty).some((r) => r.holes.length > 0)) {
        return { entries: [], error: '纸单须按顺序连续填写，不能中间留空行' };
      }
      return { entries: rows.slice(0, firstEmpty < 0 ? rows.length : firstEmpty), error: null };
    }

    root.querySelector<HTMLSelectElement>('#bf-boundary-a')?.addEventListener('change', (e) => {
      const v = (e.currentTarget as HTMLSelectElement).value;
      ui.backfill.boundaryAId = v === '' ? '' : Number(v);
      ui.backfill.plan = null;
      ui.backfill.stale = false;
      render();
    });

    root.querySelector<HTMLSelectElement>('#bf-boundary-b')?.addEventListener('change', (e) => {
      const v = (e.currentTarget as HTMLSelectElement).value;
      ui.backfill.boundaryBId = v === '' ? '' : Number(v);
      ui.backfill.plan = null;
      ui.backfill.stale = false;
      render();
    });

    // 表单任何改动都使旧核对作废（表单内容本身保留）
    root.querySelectorAll<HTMLFieldSetElement>('.bf-row').forEach((fieldset) => {
      fieldset.addEventListener('change', () => {
        const rowIdx = Number(fieldset.dataset.row);
        ui.backfill.rows[rowIdx] = readRow(rowIdx);
        ui.backfill.plan = null;
        ui.backfill.stale = false;
      });
    });

    root.querySelector<HTMLButtonElement>('#bf-check')?.addEventListener('click', () => {
      const bf = ui.backfill;
      if (bf.boundaryAId === '' || bf.boundaryBId === '') {
        ui.message = '请先选择前后两条边界流水。';
        render();
        return;
      }
      const { entries, error } = collectEntries();
      if (error) {
        ui.message = error;
        render();
        return;
      }
      const plan = planBackfill(ui.state, bf.boundaryAId as number, bf.boundaryBId as number, entries);
      if (!plan.ok) {
        ui.message = `无法核对：${plan.error}`;
        render();
        return;
      }
      bf.plan = plan;
      bf.signature = stateSignature(ui.state);
      bf.stale = false;
      ui.message = null;
      render();
    });

    root.querySelector<HTMLButtonElement>('#bf-confirm')?.addEventListener('click', () => {
      const bf = ui.backfill;
      // 核对后本页又保存过流水改动：表单保留，必须重新核对
      if (bf.stale || !bf.plan || bf.signature !== stateSignature(ui.state)) {
        bf.plan = null;
        bf.signature = null;
        bf.stale = true;
        ui.message = '流水在核对后发生过改动，请重新核对后再确认。';
        render();
        return;
      }
      if (bf.plan.groups.length !== 1) {
        ui.message = '仅在恰好一种归属时允许确认，请重新核对。';
        render();
        return;
      }
      const { entries, error } = collectEntries();
      if (error) {
        ui.message = error;
        render();
        return;
      }
      const gaps = bf.plan.groups[0].representative.gaps;
      let r: MutationResult;
      try {
        r = applyBackfill(
          ui.state,
          bf.boundaryAId as number,
          bf.boundaryBId as number,
          entries,
          gaps,
        );
      } catch (e) {
        ui.message = `补录未保存：${(e as Error).message}；原流水与表单已保留。`;
        render();
        return;
      }
      if (!r.ok) {
        // 整批试算矛盾：保留原流水与表单
        ui.conflict = r.conflict;
        ui.message = '补录未保存：整批插入后与历史记录矛盾，已保留原流水和补录表单。';
        render();
        return;
      }
      // 先落库：写入失败则原流水与表单都保留（内存状态也不替换）
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(r.state));
      } catch (e) {
        ui.message = `写入失败：${(e as Error).message}；原流水与补录表单已保留。`;
        render();
        return;
      }
      ui.state = r.state;
      ui.analysis = r.analysis;
      const savedCount = entries.length;
      ui.backfill = emptyBackfillDraft();
      ui.conflict = null;
      ui.message = `补录成功：已按唯一归属整批插入 ${savedCount} 笔试漏，旧记录编号与先后不变，在用垫结论已重算。`;
      render();
    });

    root.querySelector<HTMLButtonElement>('#dismiss-conflict')?.addEventListener('click', () => {
      ui.conflict = null;
      render();
    });
  }

  render();
  return { getState: () => ui.state };
}
