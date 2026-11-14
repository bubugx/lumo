import { Button as UiButton, Input as UiInput, Textarea as UiTextarea, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileText, ImagePlus, Loader2, X } from "lucide-react";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { DateTimePicker } from "./DateTimePicker";
import { call, desktop, errorText } from "../lib/bridge";
import { collectLogs, type ClientLogs } from "../lib/diagnostics";
import { serviceAddress } from "../lib/service";
import "../feedback.css";
type Picture = { name: string; mime: string; data: string; bytes: number };
const options = [2, 4, 8, 12, 24]
  .map((h) => ({
    value: String(h),
    label: h === 24 ? "近一天" : `近 ${h} 小时`,
  }))
  .concat({ value: "custom", label: "自定义时间" });
function localDate(time: number) {
  const d = new Date(time);
  return new Date(time - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export function Feedback({ onClose }: { onClose: () => void }) {
  const [range, setRange] = useState("2"),
    [end, setEnd] = useState(() => Date.now());
  const [customStart, setCustomStart] = useState(() =>
    localDate(Date.now() - 7200000),
  );
  const [customEnd, setCustomEnd] = useState(() => localDate(Date.now()));
  const [logs, setLogs] = useState<ClientLogs | null>(null),
    [loading, setLoading] = useState(true);
  const [include, setInclude] = useState(true);
  const [description, setDescription] = useState(""),
    [pictures, setPictures] = useState<Picture[]>([]);
  const [error, setError] = useState(""),
    [logError, setLogError] = useState("");
  const [busy, setBusy] = useState(false),
    [reading, setReading] = useState(false),
    [receipt, setReceipt] = useState("");
  const id = useRef(crypto.randomUUID()),
    input = useRef<HTMLInputElement>(null);
  const start =
    range === "custom"
      ? new Date(customStart).getTime()
      : end - Number(range) * 3600000;
  const until = range === "custom" ? new Date(customEnd).getTime() : end;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLogs(null);
    setLogError("");
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(until) ||
      start > until ||
      until > Date.now() + 60000 ||
      until - start > 7 * 86400000
    ) {
      setLogError("请选择有效的日志时间范围，最长 7 天。");
      setLoading(false);
      return;
    }
    void collectLogs(start, until)
      .then((value) => {
        if (active) setLogs(value);
      })
      .catch((e) => {
        if (active) setLogError(errorText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [start, until]);
  async function addImages(files: FileList | null) {
    if (!files) return;
    setError("");
    setReading(true);
    try {
      const chosen = Array.from(files);
      if (pictures.length + chosen.length > 5)
        throw new Error("最多上传 5 张图片。");
      if (
        chosen.some(
          (f) =>
            !["image/png", "image/jpeg", "image/webp"].includes(f.type) ||
            f.size > 2 * 1024 * 1024,
        )
      )
        throw new Error("请选择 2 MiB 以内的 PNG、JPEG 或 WebP 图片。");
      if (
        pictures.reduce((n, p) => n + p.bytes, 0) +
          chosen.reduce((n, f) => n + f.size, 0) >
        4.4 * 1024 * 1024
      )
        throw new Error("图片合计请控制在 4.4 MiB 以内。");
      const added = await Promise.all(
        chosen.map(
          (file) =>
            new Promise<Picture>((resolve, reject) => {
              const reader = new FileReader();
              reader.onerror = () => reject(new Error("图片读取失败"));
              reader.onload = () =>
                resolve({
                  name: file.name.slice(0, 160),
                  mime: file.type,
                  bytes: file.size,
                  data: String(reader.result).split(",")[1],
                });
              reader.readAsDataURL(file);
            }),
        ),
      );
      setPictures((p) => [...p, ...added]);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReading(false);
      if (input.current) input.current.value = "";
    }
  }
  async function submit() {
    if (!logs || description.trim().length < 5 || busy) return;
    setBusy(true);
    setError("");
    const images = pictures.map(({ name, mime, data }) => ({
      name,
      mime,
      data,
    }));
    try {
      let result: { id: string };
      if (desktop)
        result = await call("submit_feedback", {
          server: serviceAddress(),
          draft: {
            id: id.current,
            description: description.trim(),
            start: logs.start,
            end: logs.end,
            includeLogs: include,
            images,
          },
        });
      else {
        const response = await fetch(serviceAddress() + "/v1/feedback", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Lumo-Client": "desktop",
          },
          body: JSON.stringify({
            id: id.current,
            description: description.trim(),
            version: "0.1.0",
            platform: "web",
            logs: {
              text: include ? logs.text : "",
              start: logs.start,
              end: logs.end,
              truncated: include && logs.truncated,
            },
            images,
          }),
          signal: AbortSignal.timeout(45000),
        });
        result = await response.json();
        if (!response.ok)
          throw new Error(
            (result as unknown as { error: string }).error || "反馈提交失败",
          );
      }
      setReceipt(result.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="问题反馈"
      onClose={() => {
        if (!busy && !reading) onClose();
      }}
    >
      {receipt ? (
        <div className="feedback-success" role="status">
          <CheckCircle2 size={38} />
          <h3>反馈已收到</h3>
          <p>管理员可以查看你提交的问题、诊断日志和图片。</p>
          <code>编号：{receipt}</code>
          <UiButton className="primary" onClick={onClose}>
            完成
          </UiButton>
        </div>
      ) : (
        <div className="feedback-form">
          <section className="feedback-log-card" aria-label="客户端日志">
            <div className="feedback-log-top">
              <FileText size={24} />
              <div>
                <strong>客户端诊断日志</strong>
                <small>
                  {loading
                    ? "正在整理…"
                    : logs
                      ? `${logs.entries} 条 · ${(logs.bytes / 1024).toFixed(1)} KiB`
                      : "暂时无法读取"}
                </small>
              </div>
              <Select
                label="日志时间范围"
                value={range}
                onValueChange={(v) => {
                  setRange(v);
                  setEnd(Date.now());
                }}
                options={options}
                disabled={busy}
              />
            </div>
            {range === "custom" && (
              <div className="feedback-dates">
                <label>
                  开始时间
                  <DateTimePicker
                    label="日志开始时间"
                    value={customStart}
                    onChange={setCustomStart}
                    disabled={busy}
                    max={new Date()}
                  />
                </label>
                <label>
                  结束时间
                  <DateTimePicker
                    label="日志结束时间"
                    value={customEnd}
                    onChange={setCustomEnd}
                    disabled={busy}
                    max={new Date()}
                  />
                </label>
              </div>
            )}
            {logs && (
              <>
                <span className="feedback-filename">{logs.filename}</span>
                {!logs.entries && (
                  <small>所选时间内暂无日志。升级前的历史日志无法补录。</small>
                )}
                {logs.truncated && (
                  <small>日志受保留时间或大小限制，已标记为不完整。</small>
                )}
              </>
            )}
            {logError && (
              <MessageFeedback>{logError}</MessageFeedback>
            )}
            <div className="feedback-log-actions">
              <label>
                <UiInput
                  type="checkbox"
                  checked={include}
                  disabled={busy}
                  onChange={(e) => setInclude(e.target.checked)}
                />
                附带所选日志
              </label>
            </div>
          </section>
          <label className="feedback-description">
            问题描述
            <UiTextarea
              aria-label="问题描述"
              placeholder="请描述遇到的问题、复现步骤，以及你期望的结果…"
              rows={5}
              maxLength={10000}
              value={description}
              disabled={busy}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <div className="feedback-image-list">
            {pictures.map((p, i) => (
              <div className="feedback-image" key={i}>
                <img src={`data:${p.mime};base64,${p.data}`} alt={p.name} />
                <UiButton
                  title={`移除图片 ${i + 1}`}
                  aria-label={`移除图片 ${i + 1}`}
                  disabled={busy}
                  onClick={() =>
                    setPictures(pictures.filter((_, j) => i !== j))
                  }
                >
                  <X size={13} />
                </UiButton>
              </div>
            ))}
            <UiButton
              className="feedback-image-add"
              disabled={busy || reading || pictures.length >= 5}
              onClick={() => input.current?.click()}
            >
              <ImagePlus size={20} />
              <span>{reading ? "读取中…" : "添加图片"}</span>
            </UiButton>
          </div>
          <UiInput
            hidden
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            onChange={(e) => void addImages(e.target.files)}
          />
          <small className="feedback-privacy">
            仅提交所选诊断日志、问题描述和图片。日志不包含聊天正文、文件内容和
            API Key。图片最多 5 张，每张 2 MiB；服务端保留 90 天。
          </small>
          {error && (
            <MessageFeedback>{error}</MessageFeedback>
          )}
          <footer className="feedback-footer">
            <UiButton onClick={onClose} disabled={busy || reading}>
              取消
            </UiButton>
            <UiButton
              className="primary"
              disabled={
                busy ||
                reading ||
                loading ||
                !logs ||
                description.trim().length < 5
              }
              onClick={() => void submit()}
            >
              {busy && <Loader2 size={15} className="spin" />}
              {busy ? "正在提交…" : "提交反馈"}
            </UiButton>
          </footer>
        </div>
      )}
    </Modal>
  );
}
