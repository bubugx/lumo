import { useEffect, useState } from "react";
import { ArrowUpRight, Check, Copy, HeartHandshake, MessageCircle } from "lucide-react";
import { api } from "@lumo/web-shared";
import { useWebsiteLanguage } from "./language";
import "./sponsors.less";

type Entry = { id: number; name: string; description: string; url: string; imageUrl: string };
type SponsorData = { sponsors: Entry[]; supporters: Entry[] };
const wechat = "bangtz";

async function reportWebsiteClick(entryId: number) {
  if (
    navigator.doNotTrack === "1" ||
    ("globalPrivacyControl" in navigator && navigator.globalPrivacyControl === true)
  )
    return;
  try {
    const key = "lumo.sponsor-visitor";
    const existing = localStorage.getItem(key);
    const visitorId = existing || crypto.randomUUID();
    if (!existing) localStorage.setItem(key, visitorId);
    await api("/v1/sponsors/clicks", {
      method: "POST",
      credentials: "omit",
      keepalive: true,
      body: JSON.stringify({
        source: "web",
        action: "website",
        entryId,
        visitorId,
        eventId: crypto.randomUUID(),
      }),
    });
  } catch {
    // The link still opens if reporting or local storage is unavailable.
  }
}

function SponsorLink({
  entry,
  children,
  label,
}: {
  entry: Entry;
  children: React.ReactNode;
  label?: string;
}) {
  return (
    <a
      href={entry.url}
      aria-label={label}
      target="_blank"
      rel="noreferrer"
      onClick={() => void reportWebsiteClick(entry.id)}
      onAuxClick={(event) => {
        if (event.button === 1) void reportWebsiteClick(entry.id);
      }}
    >
      {children}
    </a>
  );
}

function Portrait({ entry }: { entry: Entry }) {
  const [image, setImage] = useState<"loading" | "loaded" | "failed">("loading");
  return (
    <span className="sponsor-portrait" aria-hidden="true">
      {image !== "loaded" && <span>{Array.from(entry.name)[0]?.toUpperCase()}</span>}
      {entry.imageUrl && image !== "failed" && (
        <img
          src={entry.imageUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          data-loaded={image === "loaded"}
          onLoad={() => setImage("loaded")}
          onError={() => setImage("failed")}
        />
      )}
    </span>
  );
}

export default function SponsorsPage() {
  const { t, locale } = useWebsiteLanguage();
  const [state, setState] = useState<{ data?: SponsorData; error?: boolean }>({});
  const [revision, setRevision] = useState(0);
  const [copyStatus, setCopyStatus] = useState<"success" | "failed">();
  useEffect(() => {
    let active = true;
    api("/v1/sponsors", { credentials: "omit" })
      .then((data: SponsorData) => {
        if (!Array.isArray(data?.sponsors) || !Array.isArray(data?.supporters))
          throw new Error("Invalid sponsors response");
        if (active) setState({ data });
      })
      .catch(() => {
        if (active) setState({ error: true });
      });
    return () => {
      active = false;
    };
  }, [revision]);

  async function copyWechat() {
    try {
      await navigator.clipboard.writeText(wechat);
      setCopyStatus("success");
    } catch {
      setCopyStatus("failed");
    }
  }

  const { data, error } = state;
  return (
    <main className="sponsors-page">
      <div className="sponsors-heading">
        <span className="sponsors-heading-icon">
          <HeartHandshake size={28} aria-hidden="true" />
        </span>
        <h1>{t("感谢你支持 Lumo", "Thank you for supporting Lumo")}</h1>
        <p>
          {t(
            "感谢每一位支持者，和我们一起维护这款开源工作台。",
            "Thank you to everyone who helps us keep this open-source workbench going.",
          )}
        </p>
      </div>
      <section className="sponsors-section" aria-labelledby="sponsors-title">
        <h2 id="sponsors-title">{t("赞助商", "Sponsors")}</h2>
        {error && (
          <div className="sponsors-status">
            <p role="alert">
              {t(
                "暂时无法读取赞助名单，请稍后重试。",
                "The sponsor list couldn’t be loaded. Try again in a moment.",
              )}
            </p>
            <button
              className="button"
              onClick={() => {
                setState({});
                setRevision((n) => n + 1);
              }}
            >
              {t("重试", "Retry")}
            </button>
          </div>
        )}
        {!data && !error && (
          <p className="sponsors-status" role="status">
            {t("正在加载赞助名单…", "Loading sponsors…")}
          </p>
        )}
        {data?.sponsors.length === 0 && (
          <p className="sponsors-status">{t("暂无公开赞助商。", "No public sponsors yet.")}</p>
        )}
        {!!data?.sponsors.length && (
          <ul className="sponsor-grid">
            {data.sponsors.map((entry) => (
              <li className="sponsor-card" key={entry.id}>
                <Portrait entry={entry} />
                <div>
                  <h3>{entry.name}</h3>
                  {entry.description && <p>{entry.description}</p>}
                  {entry.url && (
                    <SponsorLink
                      entry={entry}
                      label={t(`访问 ${entry.name} 网站`, `Visit the ${entry.name} website`)}
                    >
                      {t("访问网站", "Visit website")} <ArrowUpRight size={14} aria-hidden="true" />
                    </SponsorLink>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {!!data?.supporters.length && (
        <section className="sponsors-section" aria-labelledby="supporters-title">
          <h2 id="supporters-title">{t("赞助者", "Supporters")}</h2>
          <ul className="supporter-grid">
            {data.supporters.map((entry) => (
              <li key={entry.id}>
                <Portrait entry={entry} />
                {entry.url ? (
                  <SponsorLink entry={entry}>{entry.name}</SponsorLink>
                ) : (
                  <strong>{entry.name}</strong>
                )}
                {entry.description && <span>{entry.description}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="sponsor-contact" aria-labelledby="sponsor-contact-title">
        <MessageCircle size={28} aria-hidden="true" />
        <div>
          <h2 id="sponsor-contact-title">{t("成为赞助商", "Become a sponsor")}</h2>
          <p>
            {locale === "en" ? (
              <>
                To contact the project author, add <strong>{wechat}</strong> on WeChat with the note{" "}
                <strong>lumo</strong>.
              </>
            ) : (
              <>
                添加微信 <strong>{wechat}</strong>，备注 <strong>lumo</strong>，联系项目作者。
              </>
            )}
          </p>
        </div>
        <button type="button" className="button" onClick={() => void copyWechat()}>
          {copyStatus === "success" ? <Check size={15} /> : <Copy size={15} />}{" "}
          {t("复制微信号", "Copy WeChat ID")}
        </button>
        <span className="sponsor-copy-status" aria-live="polite">
          {copyStatus === "success"
            ? t("已复制微信号", "WeChat ID copied")
            : copyStatus === "failed" &&
              t(`请手动复制微信号 ${wechat}`, `Copy the WeChat ID manually: ${wechat}`)}
        </span>
      </section>
    </main>
  );
}
