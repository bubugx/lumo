import { t as translate } from "../lib/i18n";
import {
  Button as UiButton,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, FileText, ImagePlus, X } from "lucide-react";
import { Modal } from "./Modal";
import { Select } from "./Select";
import { DateTimePicker } from "./DateTimePicker";
import { call, desktop, errorText } from "../lib/bridge";
import { collectLogs, type ClientLogs } from "../lib/diagnostics";
import { serviceAddress } from "../lib/service";
import "../feedback.less";
type Picture = { name: string; mime: string; data: string; bytes: number };
const options = [2, 4, 8, 12, 24]
  .map((h) => ({
    value: String(h),
    label:
      h === 24
        ? translate("近一天", "Almost a day.")
        : translate("近 {0} 小时", "Near {0} hours", h),
  }))
  .concat({
    value: "custom",
    get label() {
      return translate("自定义时间", "Custom Time");
    },
  });
function localDate(time: number) {
  const d = new Date(time);
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function Feedback({ onClose }: { onClose: () => void }) {
  const [range, setRange] = useState("2"),
    [end, setEnd] = useState(() => Date.now());
  const [customStart, setCustomStart] = useState(() => localDate(Date.now() - 7200000));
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
    range === "custom" ? new Date(customStart).getTime() : end - Number(range) * 3600000;
  const until = range === "custom" ? new Date(customEnd).getTime() : end;
  const canSubmit = !busy && !reading && (!include || (!loading && logs !== null));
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
      setLogError(
        translate(
          "请选择有效的日志时间范围，最长 7 天。",
          "Please select a time frame of up to seven days for the valid log.",
        ),
      );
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
        throw new Error(translate("最多上传 5 张图片。", "Up to 5 images."));
      if (
        chosen.some(
          (f) =>
            !["image/png", "image/jpeg", "image/webp"].includes(f.type) || f.size > 2 * 1024 * 1024,
        )
      )
        throw new Error(
          translate(
            "请选择 2 MiB 以内的 PNG、JPEG 或 WebP 图片。",
            "Select PNG, JPEG, or WebP images up to 2 MiB in size.",
          ),
        );
      if (
        pictures.reduce((n, p) => n + p.bytes, 0) + chosen.reduce((n, f) => n + f.size, 0) >
        4.4 * 1024 * 1024
      )
        throw new Error(
          translate("图片合计请控制在 4.4 MiB 以内。", "Please keep the picture within 4.4 MiB."),
        );
      const added = await Promise.all(
        chosen.map(
          (file) =>
            new Promise<Picture>((resolve, reject) => {
              const reader = new FileReader();
              reader.onerror = () =>
                reject(new Error(translate("图片读取失败", "Image reading failed")));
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
    if (!canSubmit) return;
    setBusy(true);
    setError("");
    const selectedLogs = include ? logs : null;
    const logStart = selectedLogs?.start ?? 0;
    const logEnd = selectedLogs?.end ?? 0;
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
            start: logStart,
            end: logEnd,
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
              text: selectedLogs?.text ?? "",
              start: logStart,
              end: logEnd,
              truncated: selectedLogs?.truncated ?? false,
            },
            images,
          }),
          signal: AbortSignal.timeout(45000),
        });
        result = await response.json();
        if (!response.ok)
          throw new Error(
            (result as unknown as { error: string }).error ||
              translate("反馈提交失败", "Failed to submit feedback"),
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
      title={translate("问题反馈", "Question feedback")}
      onClose={() => {
        if (!busy && !reading) onClose();
      }}
    >
      {receipt ? (
        <div className="feedback-success" role="status">
          <CheckCircle2 size={38} />
          <h3>{translate("反馈已收到", "Feedback received")}</h3>
          <p>
            {translate(
              "管理员可以查看你提交的问题、诊断日志和图片。",
              "The administrator can view the questions, diagnostic logs and pictures you have submitted.",
            )}
          </p>
          <code>
            {translate("编号：", "Number:")}
            {receipt}
          </code>
          <UiButton className="primary" onClick={onClose}>
            {translate("完成", "Client Updates Completed")}
          </UiButton>
        </div>
      ) : (
        <div className="feedback-form">
          <section className="feedback-log-card" aria-label={translate("客户端日志", "Client Log")}>
            <div className="feedback-log-top">
              <FileText size={24} />
              <div>
                <strong>{translate("客户端诊断日志", "Client Diagnosis Log")}</strong>
                <small
                  title={
                    logs?.truncated
                      ? translate(
                          "日志受保留时间或大小限制，已标记为不完整。",
                          "Logs are marked as incomplete, subject to retention time or size.",
                        )
                      : logs && !logs.entries
                        ? translate(
                            "所选时间内暂无日志。升级前的历史日志无法补录。",
                            "No logs are available for the time selected. The history log before the upgrade cannot be supplemented.",
                          )
                        : undefined
                  }
                >
                  {loading
                    ? translate("正在整理…", "Collating...")
                    : logs
                      ? logs.entries
                        ? translate(
                            "{0} 条 · {1} KiB{2}",
                            "Feedback {0} items · {1} KiB{2}",
                            logs.entries,
                            (logs.bytes / 1024).toFixed(1),
                            logs.truncated ? translate(" · 不完整", " :: Incomplete") : "",
                          )
                        : translate(
                            "所选时间内暂无日志",
                            "No log available during the selected time",
                          )
                      : translate("暂时无法读取", "CollaborationInspection Unable to read at the moment")}
                </small>
              </div>
              <Select
                label={translate("日志时间范围", "Log Time Range")}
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
                  {translate("开始时间", "Start Time")}
                  <DateTimePicker
                    label={translate("日志开始时间", "Log Start Time")}
                    value={customStart}
                    onChange={setCustomStart}
                    disabled={busy}
                    max={new Date()}
                  />
                </label>
                <label>
                  {translate("结束时间", "End Time")}
                  <DateTimePicker
                    label={translate("日志结束时间", "Log End Time")}
                    value={customEnd}
                    onChange={setCustomEnd}
                    disabled={busy}
                    max={new Date()}
                  />
                </label>
              </div>
            )}
            <span className="feedback-filename">
              {logs?.filename ||
                (loading
                  ? translate("正在整理日志文件…", "Collating log files...")
                  : translate("未生成日志文件", "No log file generated"))}
            </span>
            {logError && <MessageFeedback>{logError}</MessageFeedback>}
            <div className="feedback-log-actions">
              <label>
                <UiInput
                  type="checkbox"
                  checked={include}
                  disabled={busy}
                  onChange={(e) => setInclude(e.target.checked)}
                />
                {translate("附带所选日志", "Attach selected log")}
              </label>
            </div>
          </section>
          <label className="feedback-description">
            {translate("问题描述（选填）", "Problem description (selection)")}
            <UiTextarea
              placeholder={translate(
                "可填写遇到的问题、复现步骤或期望结果",
                "Problems encountered, steps to replicate or expected results",
              )}
              rows={5}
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
                  title={translate("移除图片 {0}", "Feedback Remove image {0}", i + 1)}
                  aria-label={translate("移除图片 {0}", "Feedback Remove image {0}", i + 1)}
                  disabled={busy}
                  onClick={() => setPictures(pictures.filter((_, j) => i !== j))}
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
              <span>
                {reading
                  ? translate("读取中…", "Reading...")
                  : translate("添加图片", "Add Picture")}
              </span>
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
            {translate(
              "仅提交所选诊断日志、问题描述和图片。日志不包含聊天正文、文件内容和 API Key。图片最多 5 张，每张 2 MiB；服务端保留 90 天。",
              "Feedback Submit only selected diagnostic logs, problem description, and images. Logs do not include chat text, file content, and API key. Images up to 5, each up to 2 MiB; server retains for 90 days.",
            )}
          </small>
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <footer className="feedback-footer modal-actions">
            <UiButton className="secondary" onClick={onClose} disabled={busy || reading}>
              {translate("取消", "Cancel")}
            </UiButton>
            <UiButton
              className="primary"
              loading={busy}
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {busy
                ? translate("正在提交…", "Approval Card")
                : translate("提交反馈", "Submission of feedback")}
            </UiButton>
          </footer>
        </div>
      )}
    </Modal>
  );
}
