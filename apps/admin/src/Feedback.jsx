import { Empty } from "@lumo/ui";
import { Button as UiButton, Textarea as UiTextarea, MessageFeedback } from "@lumo/ui";
import React, { useEffect, useState } from "react";
import { Download, MessageSquare, RefreshCw, Trash2 } from "lucide-react";
import { Modal } from "@lumo/web-shared";
import { API } from "@lumo/web-shared";
const states = { open: "待处理", investigating: "排查中", resolved: "已解决" };
const time = (value) => new Date(value).toLocaleString("zh-CN");
function Screenshot({ issue, image }) {
  const [url, setUrl] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true,
      objectURL;
    fetch(`${API}/v1/admin/feedback/${issue}/images/${image.id}`, {
      credentials: "include",
      headers: { "X-Lumo-Client": "web" },
    })
      .then(async (r) => {
        if (!r.ok) throw new Error("图片读取失败，请检查登录状态");
        return r.blob();
      })
      .then((blob) => {
        if (live) {
          objectURL = URL.createObjectURL(blob);
          setUrl(objectURL);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [issue, image.id]);
  return (
    <div className="feedback-shot">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer">
          <img src={url} alt={image.name} />
        </a>
      ) : (
        <p>{error || "正在读取图片…"}</p>
      )}
      <small>
        {image.name} · {(image.bytes / 1024).toFixed(0)} KiB
      </small>
    </div>
  );
}
export function Feedback({ request }) {
  const [filter, setFilter] = useState("all"),
    [offset, setOffset] = useState(0),
    [data, setData] = useState({ issues: [], total: 0 });
  const [selected, setSelected] = useState(""),
    [detail, setDetail] = useState(null),
    [status, setStatus] = useState("open"),
    [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [revision, setRevision] = useState(0),
    [deleting, setDeleting] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    request(`/v1/admin/feedback?status=${filter}&offset=${offset}`)
      .then((d) => {
        if (live) setData(d);
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [filter, offset, revision]);
  useEffect(() => {
    setDetail(null);
    setError("");
    setDeleting(false);
    setMessage("");
    if (!selected) return;
    let live = true;
    request(`/v1/admin/feedback/${selected}`)
      .then((d) => {
        if (live) {
          setDetail(d.issue);
          setStatus(d.issue.status);
          setNotes(d.issue.notes);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [selected]);
  async function update(remove = false) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request(`/v1/admin/feedback/${selected}`, {
        method: remove ? "DELETE" : "PATCH",
        ...(remove ? {} : { body: JSON.stringify({ status, notes }) }),
      });
      if (remove) {
        setSelected("");
        setDetail(null);
      } else setMessage("处理状态和记录已保存");
      setRevision((r) => r + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob([detail.logs], { type: "text/plain;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `lumo-${detail.id}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="admin-feedback">
      <section className="card feedback-inbox">
        <div className="table-toolbar">
          <h2>
            用户反馈 <small>{data.total}</small>
          </h2>
          <UiButton
            className="button"
            aria-label="刷新反馈"
            disabled={loading}
            onClick={() => setRevision((r) => r + 1)}
          >
            <RefreshCw size={15} />
          </UiButton>
        </div>
        <div className="status-tabs" role="group" aria-label="反馈状态筛选">
          {[["all", "全部"], ...Object.entries(states)].map(([key, label]) => (
            <UiButton
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key);
                setOffset(0);
                setSelected("");
              }}
            >
              {label}
            </UiButton>
          ))}
        </div>
        {loading && <p role="status">正在读取反馈…</p>}
        <div className="table-scroll">
          <table className="feedback-table">
            <thead>
              <tr>
                <th>反馈内容</th>
                <th>状态</th>
                <th>平台 / 版本</th>
                <th>提交时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {data.issues.map((i) => (
                <tr
                  key={i.id}
                  onClick={() => {
                    if (!busy) setSelected(i.id);
                  }}
                >
                  <td>
                    <UiButton
                      className="feedback-summary"
                      onClick={() => setSelected(i.id)}
                    >
                      {i.summary}
                    </UiButton>
                    <small>编号 {i.id}</small>
                  </td>
                  <td>
                    <span className={`feedback-status ${i.status}`}>
                      {states[i.status]}
                    </span>
                  </td>
                  <td>
                    {i.platform}
                    <small>v{i.version}</small>
                  </td>
                  <td>{time(i.created)}</td>
                  <td>
                    <UiButton
                      className="button"
                      onClick={() => setSelected(i.id)}
                    >
                      查看详情
                    </UiButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {error && !selected && (
          <MessageFeedback>{error}</MessageFeedback>
        )}
        {!loading && !data.total && (
          <Empty title="暂无反馈" />
        )}
        <div className="feedback-pages">
          <UiButton
            className="button"
            disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - 25))}
          >
            上一页
          </UiButton>
          <span>
            {Math.floor(offset / 25) + 1} /{" "}
            {Math.max(1, Math.ceil(data.total / 25))}
          </span>
          <UiButton
            className="button"
            disabled={offset + 25 >= data.total || loading}
            onClick={() => setOffset(offset + 25)}
          >
            下一页
          </UiButton>
        </div>
        <p className="muted">反馈和附件保留 90 天，仅管理员可查看。</p>
      </section>
      {selected && (
        <Modal
          title="反馈详情"
          className="feedback-dialog"
          busy={busy}
          onClose={() => {
            setSelected("");
            setError("");
          }}
        >
          <section className="feedback-detail">
            {error && (
              <MessageFeedback>{error}</MessageFeedback>
            )}
            {message && (
              <p className="success" role="status">
                {message}
              </p>
            )}
            {detail ? (
              <>
                <div className="feedback-detail-heading">
                  <h2>问题详情</h2>
                  <span className={`feedback-status ${status}`}>
                    {states[status]}
                  </span>
                </div>
                <small className="muted">
                  {time(detail.created)} · {detail.platform} · v{detail.version}
                  <br />
                  编号 {detail.id}
                </small>
                <p className="feedback-issue-text">{detail.description}</p>
                {!!detail.images.length && (
                  <div className="feedback-shots">
                    {detail.images.map((image) => (
                      <Screenshot
                        key={image.id}
                        image={image}
                        issue={detail.id}
                      />
                    ))}
                  </div>
                )}
                <details className="feedback-log-details">
                  <summary>
                    客户端诊断日志 ·{" "}
                    {(
                      new TextEncoder().encode(detail.logs).length / 1024
                    ).toFixed(1)}{" "}
                    KiB
                  </summary>
                  <p className="muted">
                    {time(detail.log_start)} — {time(detail.log_end)}
                    {detail.log_truncated ? " · 日志不完整" : ""}
                  </p>
                  <UiButton
                    className="button"
                    disabled={!detail.logs}
                    onClick={download}
                  >
                    <Download size={14} />
                    下载日志
                  </UiButton>
                  <pre>
                    {detail.logs || "用户未附带日志，或所选时段暂无记录。"}
                  </pre>
                </details>
                <label className="field">
                  处理状态
                  <select
                    aria-label="处理状态"
                    value={status}
                    disabled={busy}
                    onChange={(e) => setStatus(e.target.value)}
                  >
                    {Object.entries(states).map(([key, label]) => (
                      <option value={key} key={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  排查记录
                  <UiTextarea
                    aria-label="排查记录"
                    rows={5}
                    maxLength={10000}
                    placeholder="记录复现步骤、定位结果或修复版本…"
                    value={notes}
                    disabled={busy}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
                <div className="feedback-detail-actions">
                  <UiButton
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      deleting ? void update(true) : setDeleting(true)
                    }
                  >
                    <Trash2 size={14} />
                    {deleting ? "确认永久删除反馈与附件" : "删除反馈"}
                  </UiButton>
                  {deleting && (
                    <UiButton
                      className="button"
                      disabled={busy}
                      onClick={() => setDeleting(false)}
                    >
                      取消删除
                    </UiButton>
                  )}
                  <UiButton
                    className="button primary"
                    disabled={busy}
                    onClick={() => void update()}
                  >
                    {busy ? "正在保存…" : "保存处理记录"}
                  </UiButton>
                </div>
              </>
            ) : (
              <div className="empty">
                <MessageSquare size={30} />
                <p>
                  {selected
                    ? "正在读取详情…"
                    : "选择一条反馈查看描述、图片和诊断日志。"}
                </p>
              </div>
            )}
          </section>
        </Modal>
      )}
    </div>
  );
}
