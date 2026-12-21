import { type CSSProperties } from "react";
import type { MorningNewspaperViewModel } from "./morningNewspaperModel.js";
import { MORNING_NEWSPAPER_CSS } from "./morningNewspaperStyles.js";

export interface MorningNewspaperProps {
  model: MorningNewspaperViewModel;
  asset?: (file: string) => string;
  copied?: boolean;
  onCopyDiscord?: () => void;
  onExportMd?: () => void;
  onExportHtml?: () => void;
  onOpenPr?: (issueKey: string, prUrl?: string) => void;
  onSonarGate?: (issueKey: string, sonarUrl?: string) => void;
  canApprovePr?: boolean;
  confirmApproveKey?: string | null;
  approvingKey?: string | null;
  approveErrors?: Record<string, string>;
  onRequestApprove?: (issueKey: string) => void;
  onCancelApprove?: () => void;
  onConfirmApprove?: (issueKey: string, prUrl?: string) => void;
}

const DEFAULT_ASSET = (file: string): string => `./newspaper/${file}`;

/** Renders the exact Egghead Morning Newspaper broadsheet dynamically from live shift data. */
export function MorningNewspaper({
  model,
  asset = DEFAULT_ASSET,
  copied = false,
  onCopyDiscord,
  onExportMd,
  onExportHtml,
  onOpenPr,
  onSonarGate,
  canApprovePr = false,
  confirmApproveKey = null,
  approvingKey = null,
  approveErrors = {},
  onRequestApprove,
  onCancelApprove,
  onConfirmApprove,
}: MorningNewspaperProps) {
  const openExternal = (url: string | undefined, cb?: () => void) => {
    if (cb) {
      cb();
      return;
    }
    if (url && typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div
      className="mnp"
      data-testid="morning-newspaper"
      style={{ "--paper": `url("${asset("paper.jpg")}")` } as CSSProperties}
    >
      <style>{MORNING_NEWSPAPER_CSS}</style>
      <div className="sheet">
        <header>
          <h1 className="mast" aria-label="Vegapunk, Egghead City Office: Morning Newspaper">
            <img src={asset("masthead.png")} alt="" />
            <img className="logo" src={asset("emblem.png")} alt="" />
          </h1>
          <p className="sub">{model.subhead}</p>
          <div className="dateline">
            <b>{model.volLabel}</b>
            <i>•</i>
            <b>{model.dateLabel}</b>
            <i>•</i>
            <b>{model.dispatchLabel}</b>
          </div>
          <nav>
            {["Office", "Issues", "Gates", "Ledger", "Failures", "Evidence", "Crew log"].map(
              (label) => (
                <a key={label} href={`#${label.toLowerCase().replaceAll(" ", "-")}`}>
                  {label.toUpperCase()}
                </a>
              )
            )}
          </nav>
        </header>

        <h2 className="headline" id="office">
          {model.headline}
        </h2>
        <p className="deck">{model.deck}</p>
        <figure>
          <div className="photo">
            <img src={asset("office.jpg")} alt="Egghead City Office floor map" />
          </div>
          <figcaption>{model.figcaption}</figcaption>
        </figure>

        <section className="cols" id="issues">
          <div>
            <h3>SHIFT OUTCOMES</h3>
            <p className="drop">{model.leadStory}</p>
          </div>
          <div>
            <h3>ECONOMICS &amp; QUALITY</h3>
            <img className="seal" src={asset("stamp-seal.png")} alt="Night shift verified" />
            {model.economicsStory.map((para, idx) => (
              <p key={idx}>{para}</p>
            ))}
          </div>
          <div>
            <h3>DISPATCHES &amp; ACTIONS</h3>
            <blockquote>{model.dispatchQuote}</blockquote>
            <div className="row">
              <button type="button" className="dark" onClick={onCopyDiscord} data-act="copy">
                {copied ? "COPIED ✓" : "COPY DISCORD"}
              </button>
              <button type="button" className="dark" onClick={onExportMd} data-act="md">
                EXPORT .MD
              </button>
              <button type="button" className="dark" onClick={onExportHtml} data-act="html">
                EXPORT .HTML
              </button>
            </div>
          </div>
        </section>

        <section className="stats" id="ledger">
          {model.stats.map((group) => (
            <div key={group.title}>
              <h3>{group.title.toUpperCase()}</h3>
              <small>{group.subtitle.toUpperCase()}</small>
              <dl>
                {group.rows.map(([k, v]) => (
                  <div key={k}>
                    <dt>{k.toUpperCase()}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </section>

        <div className="bar mid" id="failures">
          <h2>WHAT WENT WRONG (HONEST FAILURE LOG)</h2>
          <span>{model.incidentCount} INCIDENTS</span>
        </div>
        <section className="grid">
          {model.incidents.length === 0 ? (
            <div className="empty-note">
              No rejections, rollbacks, or crashes recorded this shift.
            </div>
          ) : (
            model.incidents.map((inc) => (
              <article className="box" key={inc.id}>
                <h4>{inc.issueKey}</h4>
                <img className="stamp" src={asset(inc.stampFile)} alt={inc.stampAlt} />
                <b>TIMESTAMP: {inc.time}</b>
                <p className="clip">{inc.clipText}</p>
                <details>
                  <summary>DETAILS ↗</summary>
                  <p>{inc.detailText}</p>
                </details>
              </article>
            ))
          )}
        </section>

        <div className="bar" id="evidence">
          <h2>NEEDS HUMAN &amp; MERGED EVIDENCE BADGES</h2>
          <span>
            {model.needsHumanCount} QUEUED • {model.mergedCount} MERGED
          </span>
        </div>
        <section className="grid cards" id="gates">
          {model.evidenceCards.length === 0 ? (
            <div className="empty-note">No queued or merged evidence badges in this shift.</div>
          ) : (
            model.evidenceCards.map((card) => {
              const showApprove = canApprovePr && !card.isMerged && Boolean(card.prUrl);
              const isConfirming = confirmApproveKey === card.issueKey;
              const isApproving = approvingKey === card.issueKey;
              return (
                <article key={card.issueKey}>
                  <h4>{card.issueKey}</h4>
                  <img className="stamp" src={asset(card.stampFile)} alt={card.stampAlt} />
                  <div className="meta">
                    <b>
                      TESTS:
                      <br />
                      {card.testsLabel}
                    </b>
                    <b>
                      DEBT BURNED:
                      <br />
                      {card.debtLabel}
                    </b>
                  </div>
                  <p>{card.bodyText}</p>
                  <div className="row">
                    {card.prUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          openExternal(
                            card.prUrl,
                            onOpenPr ? () => onOpenPr(card.issueKey, card.prUrl) : undefined
                          )
                        }
                      >
                        OPEN PR ↗
                      </button>
                    )}
                    {card.sonarUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          openExternal(
                            card.sonarUrl,
                            onSonarGate
                              ? () => onSonarGate(card.issueKey, card.sonarUrl)
                              : undefined
                          )
                        }
                      >
                        SONAR GATE ↗
                      </button>
                    )}
                    {showApprove &&
                      (isConfirming ? (
                        <>
                          <button
                            type="button"
                            data-testid={`confirm-approve-pr-btn-${card.issueKey}`}
                            disabled={isApproving}
                            onClick={() => onConfirmApprove?.(card.issueKey, card.prUrl)}
                          >
                            {isApproving ? "MERGING..." : "CONFIRM MERGE"}
                          </button>
                          <button
                            type="button"
                            disabled={isApproving}
                            onClick={onCancelApprove}
                          >
                            CANCEL
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          data-testid={`approve-pr-btn-${card.issueKey}`}
                          disabled={isApproving}
                          onClick={() => onRequestApprove?.(card.issueKey)}
                        >
                          HUMAN APPROVE PR
                        </button>
                      ))}
                  </div>
                  {approveErrors[card.issueKey] && (
                    <div className="err-note">{approveErrors[card.issueKey]}</div>
                  )}
                </article>
              );
            })
          )}
        </section>

        <div className="bar" id="crew-log">
          <h2>SATELLITE SIGN-OFF</h2>
          <span>✤ {model.activeCrewCount}/6 ACTIVE • CREW LOG ✤</span>
        </div>
        <section className="crew">
          {model.crewCards.map((c) => (
            <article className="box" key={c.id}>
              <div className="who">
                <img src={asset(c.portraitFile)} alt={c.name} />
                <div>
                  <h4>{c.name.toUpperCase()}</h4>
                  <span>{c.role.toUpperCase()}</span>
                  <span>{c.eventCount} EVT</span>
                  <p>{c.message}</p>
                </div>
              </div>
              <footer>
                <b>OMEGA SIGN-OFF</b>
                <b>{c.footerTag}</b>
              </footer>
            </article>
          ))}
        </section>

        <footer className="end">
          <b>MORNING NEWSPAPER</b>
          <span>✤ Satellite Sign-off Edition • Special Egghead Dispatch ✤</span>
          <b>EGGHEAD CITY OFFICE</b>
        </footer>
        <div className="colophon">
          <img src={asset("emblem.png")} alt="" />
          <p>Published by Vegapunk</p>
        </div>
      </div>
    </div>
  );
}
