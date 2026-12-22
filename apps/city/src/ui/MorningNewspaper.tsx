import { useState, type CSSProperties } from "react";
import type { ReportData } from "@vegapunk/report";
import { ComicStrip } from "./ComicStrip.js";
import { VoiceBriefingPlayer } from "./VoiceBriefingPlayer.js";
import { splitRedactedSegments, type MorningNewspaperViewModel } from "./morningNewspaperModel.js";
import { MORNING_NEWSPAPER_CSS } from "./morningNewspaperStyles.js";

export interface MorningNewspaperProps {
  model: MorningNewspaperViewModel;
  reportData?: ReportData;
  asset?: (file: string) => string;
  copied?: boolean;
  initialNightEdition?: boolean;
  onCopyDiscord?: () => void;
  onExportMd?: () => void;
  onExportHtml?: (nightEdition?: boolean) => void;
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

function RedactedText({ text }: { text: string }) {
  const segments = splitRedactedSegments(text);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === "redact" ? (
          <mark
            key={idx}
            className="mnp-redact"
            title={`Scrubbed by ledger privacy filter (${seg.value})`}
          >
            ████████
          </mark>
        ) : (
          <span key={idx}>{seg.value}</span>
        )
      )}
    </>
  );
}

/** Renders the deadpan Egghead Morning Newspaper broadsheet driven strictly by ledger & Sonar data. */
export function MorningNewspaper({
  model,
  reportData,
  asset = DEFAULT_ASSET,
  copied = false,
  initialNightEdition = false,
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
  const [nightEdition, setNightEdition] = useState(initialNightEdition);

  const openExternal = (url: string | undefined, cb?: () => void) => {
    if (cb) {
      cb();
      return;
    }
    if (url && typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const newsroomBriefs = [
    model.correctionNotice,
    ...model.obituaries,
    ...model.awards,
    model.weather,
    model.classifieds,
    model.rateLimitWire,
    ...(model.quoteOfTheNight ? [model.quoteOfTheNight] : []),
  ];

  return (
    <div
      className={`mnp ${nightEdition ? "is-night-edition" : ""}`}
      data-testid="morning-newspaper"
      style={{ "--paper": `url("${asset("paper.jpg")}")` } as CSSProperties}
    >
      <style>{MORNING_NEWSPAPER_CSS}</style>
      <div className="sheet">
        <div className="edition-bar">
          <span>{model.motto}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span>{model.priceLabel}</span>
            <button
              type="button"
              data-testid="newspaper-theme-toggle"
              onClick={() => setNightEdition((v) => !v)}
            >
              {nightEdition ? "SUNRISE EDITION" : "NIGHT EDITION"}
            </button>
          </div>
        </div>

        <header>
          <h1 className="mast" aria-label="Vegapunk, Egghead City Office: Morning Newspaper">
            <img src={asset("masthead.png")} alt="" />
            <img className="logo" src={asset("emblem.png")} alt="" />
          </h1>
          <p className="sub">{model.subhead}</p>
          <div className="dateline">
            <b>{model.volLabel}</b>
            <i>•</i>
            <b className="dateline-date">
              <span>{model.dateLabel}</span>
              {model.shiftTimeLabel && (
                <span className="dateline-window" data-testid="newspaper-shift-window">
                  {model.shiftTimeLabel}
                </span>
              )}
            </b>
            <i>•</i>
            <b>{model.dispatchLabel}</b>
          </div>
          <nav>
            {["Summary", "Briefing", "Comic", "Corrections", "Bouncer", "Wanted", "Lineup", "Failures", "Columnists"].map(
              (label) => (
                <a key={label} href={`#${label.toLowerCase()}`}>
                  {label.toUpperCase()}
                </a>
              )
            )}
          </nav>
        </header>

        <h2 className="headline" id="summary">
          {model.headline}
        </h2>
        <p className="deck">{model.deck}</p>

        <section className="summary5" data-testid="five-line-summary">
          <div className="summary5-hdr">Five-Line Shift Ledger Summary</div>
          <ul className="summary5-list">
            {model.fiveLineSummary.map((row) => (
              <li key={row.label} title={`Event: ${row.eventId}`}>
                <b>{row.label.toUpperCase()}:</b> <RedactedText text={row.value} />
              </li>
            ))}
          </ul>
        </section>

        <figure id="office">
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
              <button
                type="button"
                className="dark"
                onClick={() => onExportHtml?.(nightEdition)}
                data-act="html"
              >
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

        <div className="bar mid" id="corrections">
          <h2>CORRECTIONS, OBITUARIES &amp; NEWSROOM WIRE</h2>
          <span>HOVER ANY CARD FOR EVENT ID</span>
        </div>
        <section className="briefs-grid">
          {newsroomBriefs.map((card, idx) => (
            <article
              key={`${card.title}-${idx}`}
              className="brief-card"
              title={`Event: ${card.eventId}`}
            >
              <h4>{card.title}</h4>
              {card.badgeText && (
                <span className={`stamp-pill is-${card.badgeTone ?? "rejected"}`}>
                  {card.badgeText}
                </span>
              )}
              <p>
                <RedactedText text={card.text} />
              </p>
            </article>
          ))}
        </section>

        <section className="visual-duo" id="bouncer">
          <div className="bouncer" data-testid="bouncer-funnel">
            <div className="bouncer-head">
              <img src={asset("portrait_a4d2d3.png")} alt="Pythagoras at the door" />
              <div>
                <h3>THE BOUNCER FUNNEL</h3>
                <small>Pythagoras checks IDs at every verification gate</small>
              </div>
            </div>
            {model.bouncerFunnel.map((stage) => (
              <div
                key={stage.label}
                className="bouncer-step"
                title={`Event: ${stage.eventId}`}
              >
                <span>{stage.label}</span>
                <div className="bouncer-track">
                  <div className="bouncer-fill" style={{ width: `${stage.percent}%` }} />
                </div>
                <b>
                  {stage.count}
                  {stage.dropped > 0 ? ` (-${stage.dropped})` : ""}
                </b>
              </div>
            ))}
          </div>

          <aside
            className="receipt"
            data-testid="thermal-receipt"
            title={`Event: ${model.thermalReceipt.eventId}`}
          >
            <div className="receipt-hdr">
              <b>EGGHEAD COMPUTE MART</b>
              <div>LEDGER THERMAL RECEIPT</div>
            </div>
            {model.thermalReceipt.items.map((item) => (
              <div
                key={item.label}
                className="receipt-row"
                title={`Event: ${item.eventId}`}
              >
                <span>{item.label}</span>
                <span>{item.amount}</span>
              </div>
            ))}
            <div className="receipt-total">
              <div className="receipt-row">
                <span>MERGES / ATTEMPTS</span>
                <span>
                  {model.thermalReceipt.merged} / {model.thermalReceipt.attempted}
                </span>
              </div>
              <div className="receipt-row">
                <span>COST PER MERGE</span>
                <span>{model.thermalReceipt.costPerMerge}</span>
              </div>
              <div className="receipt-row">
                <span>TOTAL SPENT</span>
                <span>{model.thermalReceipt.totalUsd}</span>
              </div>
            </div>
            <div className="receipt-foot">THANK YOU FOR SHOPPING EGGHEAD</div>
          </aside>
        </section>

        {model.cctvFrames.length > 0 && (
          <>
            <div className="bar mid">
              <h2>SECURITY CAMERA LOG (BLACKOUT MOMENTS)</h2>
              <span>{model.cctvFrames.length} FRAME(S)</span>
            </div>
            <section className="cctv-grid" data-testid="cctv-frames">
              {model.cctvFrames.map((frame) => (
                <article
                  key={frame.id}
                  className="cctv-card"
                  title={`Event #${frame.seq}: ${frame.id}`}
                >
                  <div className="cctv-frame">
                    <div
                      className="cctv-stage"
                      style={{
                        left: `${frame.panLeftPct}%`,
                        top: `${frame.panTopPct}%`,
                        width: `${frame.zoomPct}%`,
                        height: `${frame.zoomPct}%`,
                      }}
                    >
                      <img
                        className="cctv-map"
                        src={frame.mapSrc}
                        alt={`${frame.cameraLabel} floor projection`}
                      />
                      {frame.isBlackout && <div className="cctv-blackout-tint" />}
                      {frame.actors.map((actor) => (
                        <div
                          key={actor.id}
                          className={`cctv-actor ${actor.isTarget ? "is-target" : ""}`}
                          style={{
                            left: `${actor.xPct}%`,
                            top: `${actor.yPct}%`,
                          }}
                          title={`${actor.name} (${actor.status})`}
                        >
                          <img src={actor.spriteSrc} alt={actor.name} />
                          {(actor.isTarget || actor.badge) && (
                            <span className="cctv-actor-tag">
                              {actor.badge ?? actor.name.toUpperCase()}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                    <span className="cctv-rec">
                      ● {frame.cameraLabel} · {frame.time}
                    </span>
                    <span className="cctv-hud">
                      SEQ #{frame.seq} · {frame.stepLabel.toUpperCase()}
                      {frame.issueKey ? ` · ${frame.issueKey.slice(0, 12)}` : ""}
                    </span>
                    <div className="cctv-scan" />
                  </div>
                  <p>
                    <RedactedText text={frame.caption} />
                  </p>
                </article>
              ))}
            </section>
          </>
        )}

        {model.wantedPosters.length > 0 && (
          <>
            <div className="bar mid" id="wanted">
              <h2>WANTED: TOUGHEST REJECTED FIXES</h2>
              <span>BOUNTY IN TECH DEBT MINUTES</span>
            </div>
            <section className="wanted-grid" data-testid="wanted-posters">
              {model.wantedPosters.map((w) => (
                <article
                  key={w.id}
                  className="wanted-card"
                  title={`Event: ${w.id}`}
                >
                  <div className="wanted-banner">WANTED</div>
                  <div className="wanted-bounty">BOUNTY: {w.debtMinutes}m DEBT</div>
                  <h4>{w.issueKey}</h4>
                  <span className={`stamp-pill is-${w.verdictTone}`}>{w.verdictLabel}</span>
                  <p className="clip">
                    <RedactedText text={w.clipText} />
                  </p>
                  <details>
                    <summary>DOSSIER ↗</summary>
                    <p>
                      <RedactedText text={w.detailText} />
                    </p>
                  </details>
                </article>
              ))}
            </section>
          </>
        )}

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
              <article className="box" key={inc.id} title={`Event: ${inc.id}`}>
                <h4>{inc.issueKey}</h4>
                <img className="stamp" src={asset(inc.stampFile)} alt={inc.stampAlt} />
                <span className={`stamp-pill is-${inc.verdictTone}`}>{inc.verdictLabel}</span>
                <b>TIMESTAMP: {inc.time}</b>
                <p className="clip">
                  <RedactedText text={inc.clipText} />
                </p>
                <details>
                  <summary>DETAILS ↗</summary>
                  <p>
                    <RedactedText text={inc.detailText} />
                  </p>
                </details>
              </article>
            ))
          )}
        </section>

        <div className="bar" id="lineup">
          <h2>NEEDS HUMAN &amp; MERGED EVIDENCE BADGES (POLICE LINEUP)</h2>
          <span>
            {model.needsHumanCount} QUEUED • {model.mergedCount} MERGED
          </span>
        </div>
        <section className="lineup-strip" id="gates" data-testid="police-lineup">
          {model.evidenceCards.length === 0 ? (
            <div className="empty-note">No queued or merged evidence badges in this shift.</div>
          ) : (
            model.evidenceCards.map((card, idx) => {
              const showApprove = canApprovePr && !card.isMerged && Boolean(card.prUrl);
              const isConfirming = confirmApproveKey === card.issueKey;
              const isApproving = approvingKey === card.issueKey;
              return (
                <article
                  key={card.issueKey}
                  className="lineup-card"
                  title={`Event: ${card.eventId}`}
                >
                  <h4>{card.isMerged ? card.issueKey : `SUSPECT #${idx + 1}: ${card.issueKey}`}</h4>
                  <img className="stamp" src={asset(card.stampFile)} alt={card.stampAlt} />
                  <span className={`stamp-pill is-${card.verdictTone}`}>{card.verdictLabel}</span>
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
                  <p>
                    <RedactedText text={card.isMerged ? card.bodyText : card.allegedCrime} />
                  </p>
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

        <div className="bar" id="columnists">
          <h2>SATELLITE SIGN-OFF (NEWSROOM COLUMNISTS)</h2>
          <span>✤ {model.activeCrewCount}/6 ACTIVE • CREW LOG ✤</span>
        </div>
        <section className="crew">
          {model.crewCards.map((c) => (
            <article className="box" key={c.id} title={`Event: ${c.eventId}`}>
              <div className="who">
                <img src={asset(c.portraitFile)} alt={c.name} />
                <div>
                  <h4>{c.name.toUpperCase()}</h4>
                  <span>{c.role.toUpperCase()}</span>
                  <span>{c.eventCount} EVT</span>
                  <p>
                    <em>“<RedactedText text={c.columnistQuip} />”</em>
                  </p>
                  <p>
                    <RedactedText text={c.factualLine} />
                  </p>
                </div>
              </div>
              <footer>
                <b>OMEGA SIGN-OFF</b>
                <b>{c.footerTag}</b>
              </footer>
            </article>
          ))}
        </section>

        {reportData && <VoiceBriefingPlayer reportData={reportData} asset={asset} />}
        {reportData && <ComicStrip reportData={reportData} nightEdition={nightEdition} />}

        <footer className="end">
          <b>MORNING NEWSPAPER</b>
          <span>✤ {model.motto} • {model.priceLabel} ✤</span>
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
