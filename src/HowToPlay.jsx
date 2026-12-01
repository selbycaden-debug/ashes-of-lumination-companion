import { useEffect, useState } from "react";

const ASSET_VERSION = "3";

export default function HowToPlay() {
 const [data, setData] = useState(null);
 const [error, setError] = useState("");
 const [step, setStep] = useState(0);
 const [view, setView] = useState("steps");
 const [roleIndex, setRoleIndex] = useState(0);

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

 return (
 <main className="briefing">
 <div className="briefing-wrap">
 <img className="briefing-logo" src={`/logo/logo-640.webp?v=${ASSET_VERSION}`} alt="Ashes of Lumination" />
 <p className="briefing-kicker">How to play</p>
 {error && <p className="briefing-todo">{error}</p>}
 {!data && !error && <p>Pulling the briefing…</p>}
 {data && view === "steps" && current && (
 <section data-testid="briefing-step">
 <p className="briefing-count" data-testid="briefing-indicator">{step + 1} of {steps.length}</p>
 <h1 data-testid="briefing-title">{current.title}</h1>
 {current.blocks.map((block, index) => <Block key={index} block={block} />)}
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
 <nav className="briefing-nav">
 {view === "steps" ? (
 <>
 <button type="button" data-testid="briefing-back" disabled={step === 0} onClick={() => go(step - 1)}>Back</button>
 <button type="button" data-testid="briefing-roles" onClick={() => setView("roles")}>Roles</button>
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

function Block({ block }) {
 if (block.type === "todo") return <p className="briefing-todo" data-testid="briefing-todo">{block.text}</p>;
 if (block.type === "goals") {
  return (
 <div className="briefing-goals">
 {block.items.map((item) => (
 <p key={item.side + item.text}><strong>{item.side}.</strong> {item.text}</p>
 ))}
 </div>
 );
 }
 if (block.type === "list") {
  return (
 <div>
 <h2>{block.label}</h2>
 <ul className="briefing-list">
 {block.items.map((item) => <li key={item.name}><strong>{item.name}.</strong> {item.text}</li>)}
 </ul>
 </div>
 );
 }
 return <p>{block.text}</p>;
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
 <h2>In brief</h2>
 <p>{role.short}</p>
 <h2>Ability</h2>
 <p>{role.ability}</p>
 <div className="briefing-role-nav">
 <button type="button" data-testid="role-prev" disabled={index === 0} onClick={onPrev}>Prev</button>
 <button type="button" data-testid="role-next" disabled={index >= total - 1} onClick={onNext}>Next</button>
 </div>
 </div>
 </div>
 </article>
 );
}
