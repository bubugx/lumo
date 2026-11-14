import {Empty} from "@lumo/ui";
import { Button as UiButton, Input as UiInput, Textarea as UiTextarea, MessageFeedback } from "@lumo/ui";
import React, { useEffect, useState } from "react";
import { Download, Plus, RefreshCw, Upload, Check } from "lucide-react";
import { Modal } from "@lumo/web-shared";
import "./client-releases.css";
const platforms = [
  ["darwin-aarch64", "macOS · Apple 芯片"],
  ["darwin-x86_64", "macOS · Intel"],
  ["windows-x86_64", "Windows · x64"],
  ["windows-aarch64", "Windows · ARM64"],
  ["linux-x86_64", "Linux · x64"],
  ["linux-aarch64", "Linux · ARM64"],
];
const names = Object.fromEntries(platforms);
const statuses = { draft: "草稿", published: "已发布", withdrawn: "已下架" };
export function ClientReleases({ request }) {
  const [releases, setReleases] = useState([]),
    [loading, setLoading] = useState(true);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [creating, setCreating] = useState(false);
  const [action, setAction] = useState(null);
  const [version, setVersion] = useState(""),
    [notes, setNotes] = useState("");
  const [artifacts, setArtifacts] = useState([
    { target: "darwin-aarch64", url: "", signature: "" },
  ]);
  const [formError, setFormError] = useState("");
  async function load() {
    setLoading(true);
    setError("");
    try {
      setReleases((await request("/v1/admin/client-releases")).releases);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  function patch(target, value) {
    setArtifacts((items) =>
      items.map((item) =>
        item.target === target ? { ...item, ...value } : item,
      ),
    );
  }
  return (
    <section className="client-releases">
      <div className="client-release-toolbar">
        <p>版本默认保存为草稿，确认更新包签名和平台后再发布。</p>
        <div>
          <UiButton
            className="button"
            disabled={loading}
            onClick={() => void load()}
            aria-label="刷新客户端版本"
          >
            <RefreshCw size={15} />
          </UiButton>
          <UiButton
            className="button primary"
            onClick={() => {
              setCreating(true);
              setFormError("");
            }}
          >
            <Plus size={16} />
            新增客户端版本
          </UiButton>
        </div>
      </div>
      {error && (
        <MessageFeedback>{error}</MessageFeedback>
      )}
      {loading ? (
        <div className="empty" role="status">
          正在加载版本…
        </div>
      ) : !releases.length ? (
        <Empty title="尚未发布客户端更新" description="新建版本并登记签名更新包。" />
      ) : (
        <div className="client-release-list">
          {releases.map((release) => (
            <article className="card" key={release.id}>
              <header>
                <div>
                  <h2>
                    v{release.version}
                    <span className={`release-status ${release.status}`}>
                      {statuses[release.status]}
                    </span>
                  </h2>
                  <small>
                    {new Date(
                      release.published || release.created,
                    ).toLocaleString("zh-CN")}
                  </small>
                </div>
                <UiButton
                  className={`button ${release.status !== "published" ? "primary" : ""}`}
                  disabled={busy}
                  onClick={() => setAction(release)}
                >
                  {release.status === "published" ? "下架版本" : "发布更新"}
                </UiButton>
              </header>
              <p className="client-release-notes">{release.notes}</p>
              <div className="client-release-targets">
                {release.artifacts.map((item) => (
                  <span key={item.target}>
                    <Check size={13} />
                    {names[item.target]}
                  </span>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
      {creating && (
        <Modal
          title="新增客户端版本"
          busy={busy}
          onClose={() => setCreating(false)}
          className="client-release-dialog"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setFormError("");
              try {
                await request("/v1/admin/client-releases", {
                  method: "POST",
                  body: JSON.stringify({ version, notes, artifacts }),
                });
                setCreating(false);
                setVersion("");
                setNotes("");
                setArtifacts([
                  { target: "darwin-aarch64", url: "", signature: "" },
                ]);
                await load();
              } catch (e) {
                setFormError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="field">
              版本号
              <UiInput
                aria-label="客户端版本号"
                placeholder="例如 0.1.1"
                maxLength={40}
                required
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                disabled={busy}
              />
            </label>
            <label className="field">
              更新说明
              <UiTextarea
                aria-label="客户端更新说明"
                placeholder="告诉用户这次更新了什么"
                maxLength={12000}
                required
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={busy}
              />
            </label>
            <div className="field">
              <span>包含的平台</span>
              <div
                className="client-release-platforms"
                role="group"
                aria-label="更新平台"
              >
                {platforms.map(([target, name]) => (
                  <UiButton
                    type="button"
                    key={target}
                    disabled={busy}
                    aria-pressed={artifacts.some(
                      (item) => item.target === target,
                    )}
                    onClick={() =>
                      setArtifacts((items) =>
                        items.some((item) => item.target === target)
                          ? items.filter((item) => item.target !== target)
                          : [...items, { target, url: "", signature: "" }],
                      )
                    }
                  >
                    {artifacts.some((item) => item.target === target) && (
                      <Check size={13} />
                    )}{" "}
                    {name}
                  </UiButton>
                ))}
              </div>
            </div>
            {artifacts.map((item) => (
              <fieldset
                className="client-release-artifact"
                key={item.target}
                disabled={busy}
              >
                <legend>{names[item.target]}</legend>
                <label className="field">
                  更新包地址
                  <UiInput
                    aria-label={`${names[item.target]} 更新包地址`}
                    type="url"
                    placeholder={
                      item.target.startsWith("darwin")
                        ? "https://downloads.example.com/Lumo.app.tar.gz"
                        : "https://downloads.example.com/Lumo-setup.exe"
                    }
                    maxLength={2048}
                    required
                    value={item.url}
                    onChange={(e) =>
                      patch(item.target, { url: e.target.value })
                    }
                  />
                </label>
                <label className="field">
                  签名（.sig）
                  <UiTextarea
                    aria-label={`${names[item.target]} 签名`}
                    placeholder="粘贴 .sig 文件中的完整内容，或从下方导入"
                    required
                    rows={3}
                    maxLength={4096}
                    value={item.signature}
                    onChange={(e) =>
                      patch(item.target, { signature: e.target.value })
                    }
                  />
                </label>
                <label className="button client-release-signature-import">
                  <Upload size={14} />
                  导入签名文件
                  <UiInput
                    type="file"
                    accept=".sig"
                    aria-label={`${names[item.target]} 导入签名文件`}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 4096) {
                        setFormError("签名文件不能超过 4 KiB");
                        return;
                      }
                      patch(item.target, {
                        signature: (await file.text()).trim(),
                      });
                      e.target.value = "";
                    }}
                  />
                </label>
              </fieldset>
            ))}
            <p className="muted client-release-help">
              请上传 Tauri 构建生成的签名更新包到静态文件服务，并填写 HTTPS
              下载地址。macOS 使用 .app.tar.gz；普通 ZIP / DMG
              不用于应用内更新。签名必须绑定本次版本号。
            </p>
            {formError && (
              <MessageFeedback>{formError}</MessageFeedback>
            )}
            <footer className="dialog-actions">
              <UiButton
                type="button"
                className="button"
                disabled={busy}
                onClick={() => setCreating(false)}
              >
                取消
              </UiButton>
              <UiButton
                className="button primary"
                disabled={busy || !artifacts.length}
              >
                {busy ? "保存中…" : "保存草稿"}
              </UiButton>
            </footer>
          </form>
        </Modal>
      )}
      {action && (
        <Modal
          title={
            action.status === "published" ? "下架客户端版本" : "发布客户端更新"
          }
          busy={busy}
          onClose={() => setAction(null)}
        >
          <p>
            {action.status === "published"
              ? `下架 v${action.version} 后，检查更新接口将不再分发该版本。已下载的签名包仍可离线安装。`
              : `发布 v${action.version} 后，对应平台的旧版客户端下次检查时会提示更新。`}
          </p>
          <p className="muted">
            {action.artifacts.map((a) => names[a.target]).join(" · ")}
          </p>
          {error && (
            <MessageFeedback>{error}</MessageFeedback>
          )}
          <footer className="dialog-actions">
            <UiButton
              className="button"
              disabled={busy}
              onClick={() => setAction(null)}
            >
              取消
            </UiButton>
            <UiButton
              className="button primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  await request(
                    `/v1/admin/client-releases/${action.id}/status`,
                    {
                      method: "POST",
                      body: JSON.stringify({
                        status:
                          action.status === "published"
                            ? "withdrawn"
                            : "published",
                      }),
                    },
                  );
                  setAction(null);
                  await load();
                } catch (e) {
                  setError(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy
                ? "处理中…"
                : action.status === "published"
                  ? "确认下架"
                  : "确认发布"}
            </UiButton>
          </footer>
        </Modal>
      )}
    </section>
  );
}
