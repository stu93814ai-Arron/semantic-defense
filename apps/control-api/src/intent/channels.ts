/**
 * 意圖通道池。分析與聊天各一把號誌，預設 6 與 2，總數 8，互不借用。
 *
 * 有設定＝環境變數存在且 trim 後不是空字串。
 * 三個都沒設定（未定義、空字串或只有空白）用預設。
 * 只設定一個或兩個就拒絕，不以預設補齊。
 * 三個都設定時，trim 後必須是十進位正整數：不含正負號、小數、科學記號、十六進位與前導零，
 * 且為安全整數，聊天加分析等於總數（和也必須是安全整數）。否則拒絕啟動。
 * 錯誤訊息固定，不含輸入原值。
 * 滿載立刻回 channel_busy，不排隊、不重試、不等待。這個原因碼只留在池內。
 */

export const INTENT_CHANNELS_REFUSE = "意圖通道設定不合法，拒絕啟動";
export const INTENT_CHANNEL_TIMEOUT = "意圖通道等候逾時";

const POSITIVE = /^[1-9][0-9]*$/;

export type IntentChannelCounts = { total: number; chat: number; analysis: number };
export type IntentChannelKind = "analysis" | "chat";
export type ChannelBusy = { ok: false; reason: "channel_busy" };
export type ChannelLease = { readonly kind: IntentChannelKind; release(): void };
export type AcquireResult = { ok: true; lease: ChannelLease } | ChannelBusy;
export type ChannelRunOpts = { timeoutMs?: number };

type Slot = { limit: number; held: number };
type Env = Record<string, string | undefined>;

function defaults(): IntentChannelCounts {
  return { total: 8, chat: 2, analysis: 6 };
}

function trimmed(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  return text.length === 0 ? undefined : text;
}

function configured(env: Env): string[] {
  return [
    trimmed(env.INTENT_CHANNELS_TOTAL),
    trimmed(env.INTENT_CHANNELS_CHAT),
    trimmed(env.INTENT_CHANNELS_ANALYSIS),
  ].filter((item): item is string => item !== undefined);
}

function positiveInt(text: string): number | undefined {
  if (!POSITIVE.test(text)) return undefined;
  const n = Number(text);
  if (!Number.isSafeInteger(n)) return undefined;
  return n;
}

function asTrio(values: string[]): [string, string, string] | undefined {
  const total = values[0];
  const chat = values[1];
  const analysis = values[2];
  if (total === undefined || chat === undefined || analysis === undefined) return undefined;
  return [total, chat, analysis];
}

function counted(total: number, chat: number, analysis: number): IntentChannelCounts | undefined {
  const sum = chat + analysis;
  if (!Number.isSafeInteger(sum) || sum !== total) return undefined;
  return { total, chat, analysis };
}

function parseTrio(texts: readonly [string, string, string]): IntentChannelCounts | undefined {
  const total = positiveInt(texts[0]);
  const chat = positiveInt(texts[1]);
  const analysis = positiveInt(texts[2]);
  if (total === undefined || chat === undefined || analysis === undefined) return undefined;
  return counted(total, chat, analysis);
}

function limitsOk(counts: IntentChannelCounts): boolean {
  if (!Number.isSafeInteger(counts.total) || counts.total <= 0) return false;
  if (!Number.isSafeInteger(counts.chat) || counts.chat <= 0) return false;
  if (!Number.isSafeInteger(counts.analysis) || counts.analysis <= 0) return false;
  const parsed = counted(counts.total, counts.chat, counts.analysis);
  return parsed !== undefined;
}

/** 讀三個 INTENT_CHANNELS_* 。不合法就丟出固定中文錯誤，不含原值。 */
export function parseIntentChannels(env: Env = process.env): IntentChannelCounts {
  const set = configured(env);
  if (set.length === 0) return defaults();
  if (set.length !== 3) throw new Error(INTENT_CHANNELS_REFUSE);
  const trio = asTrio(set);
  const counts = trio ? parseTrio(trio) : undefined;
  if (!counts) throw new Error(INTENT_CHANNELS_REFUSE);
  return counts;
}

function busy(): ChannelBusy {
  return { ok: false, reason: "channel_busy" };
}

/** 通道在 fn 的 promise 落定時才還。忽略中止、一直不結束的工作會占住名額（fail-closed）。 */
function releaseWhenSettled(task: Promise<unknown>, release: () => void): void {
  void task.then(release, release);
}

function positiveMs(timeoutMs: number | undefined): timeoutMs is number {
  return typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0;
}

/**
 * 先中止再拒絕，讓逾時贏過監聽器裡同步完成的工作。
 * 工作先結束就清掉計時，避免事後再中止。
 * 這裡不釋放通道：租約要等 fn 自己的 promise 落定（見 releaseWhenSettled）。
 */
function runLimited<T>(work: T | Promise<T>, timeoutMs: number | undefined, abort: () => void): Promise<T> {
  const task = Promise.resolve(work);
  if (!positiveMs(timeoutMs)) return task;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      abort();
      reject(new Error(INTENT_CHANNEL_TIMEOUT));
    }, timeoutMs);
    const clear = (): void => { clearTimeout(timer); };
    task.then(
      (value) => { clear(); resolve(value); },
      (err: unknown) => { clear(); reject(err); },
    );
  });
}

export class IntentChannelPool {
  private readonly analysis: Slot;
  private readonly chat: Slot;

  constructor(counts: IntentChannelCounts = defaults()) {
    if (!limitsOk(counts)) throw new Error(INTENT_CHANNELS_REFUSE);
    this.analysis = { limit: counts.analysis, held: 0 };
    this.chat = { limit: counts.chat, held: 0 };
  }

  /** 立刻取得或回忙碌。不排隊、不等待、不重試。 */
  acquire(kind: IntentChannelKind): AcquireResult {
    const slot = this.slot(kind);
    if (!slot || slot.held >= slot.limit) return busy();
    slot.held += 1;
    return { ok: true, lease: this.lease(kind, slot) };
  }

  /**
   * 取得後執行 fn。呼叫端在 timeoutMs 到點被拒絕，訊息不變。
   * 通道要等 fn 的 promise 落定才釋放；中止後立刻結束的工作，結果與立刻釋放相同。
   * 滿載則立刻回忙碌，不呼叫 fn。
   */
  async withChannel<T>(
    kind: IntentChannelKind,
    fn: (signal: AbortSignal) => T | Promise<T>,
    opts?: ChannelRunOpts,
  ): Promise<T | ChannelBusy> {
    const got = this.acquire(kind);
    if (!got.ok) return got;
    const ac = new AbortController();
    const task = Promise.resolve().then(() => fn(ac.signal));
    releaseWhenSettled(task, () => { got.lease.release(); });
    return await runLimited(task, opts?.timeoutMs, () => { ac.abort(); });
  }

  private slot(kind: IntentChannelKind): Slot | undefined {
    if (kind === "analysis") return this.analysis;
    if (kind === "chat") return this.chat;
    return undefined;
  }

  private lease(kind: IntentChannelKind, slot: Slot): ChannelLease {
    let open = true;
    return {
      kind,
      release: () => {
        if (!open) return;
        open = false;
        slot.held -= 1;
      },
    };
  }
}
