import { useEffect, useRef, useState } from "react";
import { Glossary, GlossaryText } from "./glossary.jsx";

const ASSET_VERSION = "3";

export default function HowToPlay() {
 const [data, setData] = useState(null);
 const [error, setError] = useState("");
 const [step, setStep] = useState(0);
 const [view, setView] = useState("steps");
 const [roleIndex, setRoleIndex] = useState(0);
 const scroller = useRef(null);

 useEffect(() => {
  let stop = false;
  fetch("/api/briefing")
   .then((res) => res.json())
   .then((body) => { if (!stop) setData(body); })
   .catch(() => { if (!stop) setError("The briefing did not load."); });
  return () => { stop = true; };
 }, []);

 const steps = data?.steps || [];
 const roles = data?.roles || [];
 const current = steps[step];
 const role = roles[roleIndex];

 function go(next) {
  setStep((value) => Math.max(0, Math.min(steps.length - 1, next)));
 }

 useEffect(() => {
  function onKey(event) {
   if (event.target && ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName)) return;
   if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
   event.preventDefault();
   const dir = event.key === "ArrowRight" ? 1 : -1;
   if (view === "role") {
    setRoleIndex((value) => Math.max(0, Math.min(roles.length - 1, value + dir)));
    return;
   }
   if (view === "steps") go(step + dir);
  }
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
 }, [view, step, steps.length, roles.length]);

 useEffect(() => {
  if (scroller.current) scroller.current.scrollTop = 0;
 }, [step, view, roleIndex]);

 return (
 <main className="briefing">
 <div className="briefing-scroll" ref={scroller}>
 <div className="briefing-wrap">
 <img className="briefing-logo" src={`/logo/logo-640.webp?v=${ASSET_VERSION}`} alt="Ashes of Lumination" />
 <p className="briefing-kicker">How to play</p>
 {error && <p className="briefing-todo">{error}</p>}
 {!data && !error && <p>Pulling the briefing…</p>}
 {data && view === "steps" && current && (
 <section className="briefing-stage" data-testid="briefing-step">
 <div>
 <p className="briefing-count" data-testid="briefing-indicator">{step + 1} of {steps.length}</p>
 <h1 data-testid="briefing-title">{current.title}</h1>
 <ul className="briefing-points">
 {(current.points || []).map((point) => <li key={point}><GlossaryText text={point} groups={data.glossary} /></li>)}
 </ul>
 {current.todo && <p className="briefing-todo" data-testid="briefing-todo">{current.todo}</p>}
 </div>
 <aside className="briefing-art" aria-hidden="true">
 {(current.portraits || []).map((portrait) => (
 <figure key={portrait.id}>
 <img src={`${portrait.portrait}?v=${ASSET_VERSION}`} alt="" />
 <figcaption>{portrait.name}</figcaption>
 </figure>
 ))}
 </aside>
 </section>
 )}
 {data && view === "glossary" && (
 <section data-testid="briefing-glossary">
 <h1>Glossary</h1>
 <p>The words of the table, in plain language.</p>
 <Glossary groups={data.glossary} />
 </section>
 )}
 {data && view === "roles" && <RoleGrid roles={roles} teams={data.teams} note={data.rolesNote} onOpen={(index) => { setRoleIndex(index); setView("role"); }} />}
 {data && view === "role" && role && (
 <RoleDetail
 role={role}
 index={roleIndex}
 total={roles.length}
 onPrev={() => setRoleIndex((value) => Math.max(0, value - 1))}
 onNext={() => setRoleIndex((value) => Math.min(roles.length - 1, value + 1))}
 onBack={() => setView("roles")}
 />
 )}
 </div>
 </div>
 <nav className="briefing-nav">
 {view === "steps" ? (
 <>
 <button type="button" data-testid="briefing-back" disabled={step === 0} onClick={() => go(step - 1)}>Back</button>
 <button type="button" data-testid="briefing-roles" onClick={() => setView("roles")}>Roles</button>
 <button type="button" data-testid="briefing-glossary-open" onClick={() => setView("glossary")}>Glossary</button>
 <button type="button" data-testid="briefing-next" disabled={step >= steps.length - 1} onClick={() => go(step + 1)}>Next</button>
 </>
 ) : (
 <button type="button" data-testid="briefing-back-steps" onClick={() => setView("steps")}>Back to the steps</button>
 )}
 <a className="briefing-home" href="/">Table</a>
 </nav>
 </main>
 );
}

function RoleGrid({ roles, teams, note, onOpen }) {
 return (
 <section data-testid="briefing-roles-grid">
 <h1>Roles</h1>
 <p>All {roles.length} roles, from the role list. Choose one.</p>
 {note && <p className="briefing-todo">{note}</p>}
 {(teams || []).map((team) => (
 <div key={team}>
 <h2>{team}</h2>
 <ul className="briefing-grid">
 {roles.map((role, index) => role.team === team && (
 <li key={role.id}>
 <button type="button" data-testid="role-card" onClick={() => onOpen(index)}>
 <img src={`${role.portrait}?v=${ASSET_VERSION}`} alt="" />
 <span>{role.name}</span>
 <small>{role.team}</small>
 </button>
 </li>
 ))}
 </ul>
 </div>
 ))}
 </section>
 );
}

function RoleDetail({ role, index, total, onPrev, onNext, onBack }) {
 return (
 <article className="briefing-detail" data-testid="role-detail">
 <button type="button" className="briefing-text" onClick={onBack}>All roles</button>
 <div className="briefing-detail-body">
 <img src={`${role.portrait}?v=${ASSET_VERSION}`} alt="" />
 <div>
 <p className="briefing-count">{index + 1} of {total}</p>
 <h1>{role.name}</h1>
 <p className="briefing-faction">{role.team}</p>
 {role.when && <><h2>When it acts</h2><p>{role.when}</p></>}
 <h2>From the rulebook</h2>
 <p>{role.text}</p>
 {role.limits && <><h2>Limits</h2><p>{role.limits}</p></>}
 <div className="briefing-role-nav">
 <button type="button" data-testid="role-prev" disabled={index === 0} onClick={onPrev}>Prev</button>
 <button type="button" data-testid="role-next" disabled={index >= total - 1} onClick={onNext}>Next</button>
 </div>
 </div>
 </div>
 </article>
 );
}
