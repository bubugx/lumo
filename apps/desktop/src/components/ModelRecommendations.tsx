import { t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { BookOpenText, ChevronRight, Globe2, Layers3, Plus } from "lucide-react";
import { call, errorText } from "../lib/bridge";
import { serviceAddress } from "../lib/service";
import type { Profile } from "../lib/types";
import { reportSponsorClick } from "../lib/usage";

export const modelInterfaces = {
  responses: "OpenAI Responses（Codex）",
  anthropic: "Anthropic Messages（Claude Code）",
  openai: "OpenAI Chat Completions",
  get auto() {
    return translate("自动识别", "Automatic recognition");
  },
} satisfies Record<Profile["protocol"], string>;
export const modelProtocols = Object.keys(modelInterfaces) as Profile["protocol"][];
export type ModelEndpoints = Partial<Record<Profile["protocol"], string>>;
type ModelSetup = { endpoints: ModelEndpoints; docsUrl?: string };
type Offer = {
  id?: number;
  title: string;
  description: string;
  url: string;
  logoUrl?: string;
  modelSetup?: ModelSetup | null;
};
type Offers = { items: Offer[]; visibleLimit?: number };

function httpsLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function setupFor(item: Offer): ModelSetup | null {
  if (item.modelSetup === undefined && new URL(item.url).hostname === "yuzuapi.com") {
    // Older catalogs omit the setup field. Newer catalogs can explicitly clear it.
    return {
      endpoints: { responses: "https://api.yuzuapi.com/v1", anthropic: "https://api.yuzuapi.com" },
      docsUrl: "https://yuzuapi.com/docs.html",
    };
  }
  const setup = item.modelSetup;
  if (!setup?.endpoints) return null;
  const endpoints = Object.fromEntries(
    modelProtocols
      .map((protocol) => [protocol, setup.endpoints[protocol]])
      .filter(([, url]) => typeof url === "string" && httpsLink(url)),
  );
  const docsUrl = setup.docsUrl;
  return { endpoints, docsUrl: docsUrl && httpsLink(docsUrl) ? docsUrl : undefined };
}

export function ModelRecommendations({
  configure,
}: {
  configure: (name: string, endpoints?: ModelEndpoints) => void;
}) {
  const [data, setData] = useState<Offers>({ items: [] });
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let pending = false;
    function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      void call<Offers>("model_recommendations", { server: serviceAddress() })
        .then(({ items, visibleLimit }) => {
          if (active)
            setData({
              items: items
                .filter(
                  (item) =>
                    typeof item.title === "string" &&
                    typeof item.description === "string" &&
                    typeof item.url === "string" &&
                    httpsLink(item.url),
                )
                .map((item) => ({
                  ...item,
                  logoUrl: item.logoUrl && httpsLink(item.logoUrl) ? item.logoUrl : undefined,
                })),
              visibleLimit,
            });
        })
        .catch(() => {
          if (active) setData({ items: [] });
        })
        .finally(() => {
          pending = false;
        });
    }
    refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  if (!data.items.length) return null;
  const { visibleLimit } = data;
  const limit =
    typeof visibleLimit === "number" && Number.isSafeInteger(visibleLimit) && visibleLimit >= 0
      ? visibleLimit
      : 2;
  const more = data.items.slice(limit);

  async function visit(item: Offer, action: "website" | "docs", url: string) {
    setError("");
    void reportSponsorClick(item.id, action);
    try {
      await call("browser_external", { url });
    } catch (e) {
      setError(errorText(e));
    }
  }

  function setupModel(item: Offer, setup: ModelSetup | null) {
    void reportSponsorClick(item.id, "setup");
    configure(item.title, setup?.endpoints);
  }

  function cards(items: Offer[]) {
    return (
      <div className="model-offer-list">
        {items.map((item, index) => {
          const setup = setupFor(item);
          const docsUrl = setup?.docsUrl;
          const logoUrl = item.logoUrl?.trim() || `${new URL(item.url).origin}/favicon.ico`;
          return (
            <article
              className="model-offer"
              key={item.id ?? `${item.url}-${index}`}
              onClick={(event) => {
                if (event.target instanceof Element && !event.target.closest("button"))
                  setupModel(item, setup);
              }}
            >
              <div className="model-offer-heading">
                <span className="model-offer-mark" key={logoUrl}>
                  <img
                    src={logoUrl}
                    alt=""
                    width={24}
                    height={24}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onLoad={(event) => {
                      event.currentTarget.parentElement?.setAttribute("data-logo-loaded", "true");
                    }}
                    onError={(event) => {
                      event.currentTarget.hidden = true;
                      event.currentTarget.parentElement?.setAttribute("data-logo-failed", "true");
                    }}
                  />
                  <Layers3 size={16} aria-hidden="true" />
                </span>
                <div className="model-offer-copy">
                  <h3>{item.title}</h3>
                  <p title={item.description}>{item.description || new URL(item.url).hostname}</p>
                </div>
              </div>
              <div className="model-offer-actions">
                <Button
                  type="button"
                  className="secondary model-offer-setup"
                  aria-label={translate("接入模型：{0}", "Model Recommendations · Connect Model: {0}", item.title)}
                  title={translate("接入模型", "Access Model")}
                  onClick={() => setupModel(item, setup)}
                >
                  <Plus size={15} aria-hidden="true" />
                  {translate("接入", "Connect")}
                </Button>
                <Button
                  type="button"
                  className="text-button model-offer-link"
                  aria-label={translate("访问网站：{0}", "Model Recommendations · Visit Website: {0}", item.title)}
                  title={translate("访问官网", "Visit the network of officials")}
                  onClick={() => void visit(item, "website", item.url)}
                >
                  <Globe2 size={16} aria-hidden="true" />
                </Button>
                {docsUrl && (
                  <Button
                    type="button"
                    className="text-button model-offer-link"
                    aria-label={translate("接入文档：{0}", "Model Recommendations · Connect Document: {0}", item.title)}
                    title={translate("接入文档", "Accessing documents")}
                    onClick={() => void visit(item, "docs", docsUrl)}
                  >
                    <BookOpenText size={16} aria-hidden="true" />
                  </Button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  return (
    <section className="model-offers" aria-labelledby="model-offers-heading">
      <h2 id="model-offers-heading">{translate("赞助商", "Sponsor")}</h2>
      {limit > 0 && cards(data.items.slice(0, limit))}
      {more.length > 0 && (
        <details className="model-offer-more">
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span className="model-offer-expand">
              {translate("查看另外 ", "View another ")}
              {more.length}
              {translate(" 家供应商", " Vendors")}
            </span>
            <span className="model-offer-collapse">
              {translate("收起其他供应商", "Model Recommendations · Hide Other Suppliers")}
            </span>
          </summary>
          {cards(more)}
        </details>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </section>
  );
}
