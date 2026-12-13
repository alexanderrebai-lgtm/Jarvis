import { api, el, esc, panel } from "../common.js";
import { buildPage, ICONS } from "../hud.js";

interface Entry { t: string; outil: string; resume: string; autorise: boolean; raison?: string; origine?: string }
interface JournalData { jours: string[]; jour: string; entrees: Entry[]; erreurs: Array<{ t: string; texte: string }>; enPanne: string[] }

type Filter = "tout" | "alertes" | "refus" | "auto" | "moi";
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "tout", label: "Tout" },
  { id: "moi", label: "Mes demandes" },
  { id: "auto", label: "Automatique" },
  { id: "alertes", label: "Alertes" },
  { id: "refus", label: "Refusé" },
];

const ALERT_TOOLS = /veilleur|surveillance|securite|alerte|telephone/i;

function matches(e: Entry, f: Filter): boolean {
  if (f === "tout") return true;
  if (f === "refus") return !e.autorise;
  if (f === "alertes") return ALERT_TOOLS.test(e.outil);
  if (f === "auto") return e.origine === "automatique";
  return e.origine !== "automatique";
}

function label(day: string): string {
  const today = new Date();
  const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  if (day === iso(today)) return "Aujourd'hui";
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  if (day === iso(y)) return "Hier";
  return new Date(`${day}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
}

/** Journal : ce que Jarvis a fait, quand, pour qui, et ce qu'il a refusé. */
export function renderJournal(root: HTMLElement): void {
  const { page, left, center, right, tools } = buildPage({ id: "journal", title: "Journal", cols: "minmax(220px, 18%) 1fr minmax(260px, 22%)" });
  const refresh = el("button", "chip", "<i></i>Actualiser");
  tools.prepend(refresh);

  const days = panel("Jours", "grow", { icon: ICONS.calendar });
  left.append(days.root);
  const list = panel("Ce que j'ai fait", "grow", { icon: ICONS.list, link: false });
  const chips = el("div", "journal-filters");
  list.body.before(chips);
  center.append(list.root);
  const accords = panel("Demandes d'accord", "", { icon: ICONS.bell, accent: "red", link: false });
  const idees = panel("Idées d'amélioration", "", { icon: ICONS.pulse, accent: "gold", link: false });
  const manquesP = panel("Ce que je ne sais pas encore faire", "", { icon: ICONS.note, accent: "violet", link: false });
  const summary = panel("En bref", "", { icon: ICONS.health, accent: "green" });
  const errors = panel("Erreurs récentes", "grow", { icon: ICONS.bell, accent: "red" });
  right.append(accords.root, idees.root, manquesP.root, summary.root, errors.root);
  root.append(page);

  let data: JournalData | undefined;
  let filter: Filter = "tout";

  const draw = () => {
    if (!data) return;
    days.body.innerHTML = data.jours.length
      ? data.jours.map((d) => `<button class="journal-day ${d === data!.jour ? "on" : ""}" data-day="${d}">${esc(label(d))}</button>`).join("")
      : '<div class="empty">Rien encore.</div>';
    days.body.querySelectorAll<HTMLButtonElement>("[data-day]").forEach((b) => (b.onclick = () => void load(b.dataset.day)));
    chips.innerHTML = FILTERS.map((f) => `<button class="chip ${f.id === filter ? "on" : ""}" data-f="${f.id}">${esc(f.label)} <small>${data!.entrees.filter((e) => matches(e, f.id)).length}</small></button>`).join("");
    chips.querySelectorAll<HTMLButtonElement>("[data-f]").forEach((b) => (b.onclick = () => ((filter = b.dataset.f as Filter), draw())));
    const shown = data.entrees.filter((e) => matches(e, filter));
    list.body.innerHTML = shown.length
      ? shown
          .map((e) => {
            const time = new Date(e.t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
            const who = e.origine === "automatique" ? "auto" : e.origine?.includes("inconnu") ? "voix inconnue" : e.origine ?? "toi";
            return `<div class="journal-entry ${e.autorise ? "" : "refused"} ${ALERT_TOOLS.test(e.outil) ? "alert" : ""}"><time>${time}</time><span class="tool">${esc(e.outil)}</span><span class="what">${esc(e.resume)}${e.raison ? `<em>${esc(e.raison)}</em>` : ""}</span><span class="who">${esc(who)}</span></div>`;
          })
          .join("")
      : '<div class="empty">Rien pour ce filtre.</div>';
    const auto = data.entrees.filter((e) => e.origine === "automatique").length;
    const refused = data.entrees.filter((e) => !e.autorise).length;
    summary.body.innerHTML = `<div class="row"><span>Actions</span><span class="v strong">${data.entrees.length}</span></div><div class="row"><span>Automatiques</span><span class="v">${auto}</span></div><div class="row"><span>Refusées</span><span class="v ${refused ? "bad" : ""}">${refused}</span></div><div class="row"><span>Éléments en panne</span><span class="v ${data.enPanne.length ? "bad" : ""}">${data.enPanne.length ? esc(data.enPanne.join(", ")) : "aucun"}</span></div>`;
    errors.body.innerHTML = data.erreurs.length
      ? data.erreurs.map((e) => `<div class="journal-error"><time>${esc(new Date(e.t).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }))}</time><pre>${esc(e.texte.split("\n").slice(0, 4).join("\n"))}</pre></div>`).join("")
      : '<div class="empty">Aucune erreur enregistrée.</div>';
  };

  interface Idee { id: string; titre: string; pourquoi: string; regle: string; etat: "proposee" | "acceptee" | "refusee" }
  interface IdeesData { propositions: Idee[]; derniereRevue: string | null; message?: string }
  const drawIdees = (r: IdeesData) => {
    const ouvertes = r.propositions.filter((p) => p.etat === "proposee");
    idees.body.innerHTML = `<p class="lead">Chaque semaine, Jarvis relit où il a échoué (tu l'as corrigé, reformulé, il a été refusé) et te propose des règles. Rien ne change sans ton accord.</p>
      ${r.message ? `<p class="tip">${esc(r.message)}</p>` : ""}
      ${ouvertes.length ? ouvertes.map((p) => `<div class="memory-note" data-id="${esc(p.id)}"><p><b>${esc(p.titre)}</b><br>${esc(p.regle)}<br><small>${esc(p.pourquoi)}</small></p><div class="memory-meta"><button class="health-button small" data-ok>Accepter</button><button class="health-button small" data-no>Refuser</button></div></div>`).join("") : '<div class="empty">Aucune proposition pour l\'instant.</div>'}
      <div class="memory-meta"><small>${r.derniereRevue ? `Dernière revue : ${esc(new Date(r.derniereRevue).toLocaleDateString("fr-FR"))}` : "Pas encore de revue."}</small><button class="health-button small" data-run>Faire la revue maintenant</button></div>`;
    idees.body.querySelectorAll<HTMLElement>("[data-id]").forEach((n) => {
      const decide = async (accepte: boolean) => drawIdees(await api.invoke<IdeesData>("ameliorations:decider", { id: n.dataset.id, accepte }));
      n.querySelector<HTMLButtonElement>("[data-ok]")!.onclick = () => void decide(true);
      n.querySelector<HTMLButtonElement>("[data-no]")!.onclick = () => void decide(false);
    });
    idees.body.querySelector<HTMLButtonElement>("[data-run]")!.onclick = async (ev) => {
      (ev.target as HTMLButtonElement).disabled = true;
      drawIdees(await api.invoke<IdeesData>("ameliorations:lancer"));
    };
  };

  interface Manque { id: string; demande: string; manque: string; etat: "nouveau" | "transmis" | "fait" | "ignore"; fois: number }
  interface ManquesData { manques: Manque[]; cahier: string }
  const ETAT: Record<string, string> = { nouveau: "nouveau", transmis: "transmis", fait: "fait" };
  const drawManques = (r: ManquesData) => {
    manquesP.body.innerHTML = `<p class="lead">Quand tu me demandes quelque chose que je ne peux pas faire, je le note ici avec ce qu'il faudrait. Je ne modifie jamais mon propre code : tu transmets le cahier des charges, et la fonction est développée et publiée.</p>
      ${r.manques.length ? r.manques.map((m) => `<div class="memory-note" data-mq="${esc(m.id)}"><p><b>${esc(m.demande)}</b>${m.fois > 1 ? ` <small>(×${m.fois})</small>` : ""}<br>${esc(m.manque)}<br><small>${esc(ETAT[m.etat] ?? m.etat)}</small></p><div class="memory-meta">${m.etat !== "fait" ? `<button class="health-button small" data-e="fait">C'est fait</button>` : ""}<button class="health-button small" data-e="ignore">Ignorer</button></div></div>`).join("") : '<div class="empty">Rien pour l\'instant : tout ce que tu as demandé, je savais le faire.</div>'}
      ${r.cahier ? `<div class="memory-meta"><button class="health-button small" data-copie>Copier le cahier des charges</button></div>` : ""}`;
    manquesP.body.querySelectorAll<HTMLElement>("[data-mq]").forEach((n) => {
      n.querySelectorAll<HTMLButtonElement>("[data-e]").forEach((b) => (b.onclick = async () => drawManques(await api.invoke<ManquesData>("manques:etat", { id: n.dataset.mq, etat: b.dataset.e }))));
    });
    manquesP.body.querySelector<HTMLButtonElement>("[data-copie]")?.addEventListener("click", async (ev) => {
      const b = ev.target as HTMLButtonElement;
      try {
        await navigator.clipboard.writeText(r.cahier);
        b.textContent = "Copié ! Colle-le dans ta conversation de développement.";
        drawManques(await api.invoke<ManquesData>("manques:transmis"));
      } catch {
        b.textContent = "Copie impossible : sélectionne le texte à la main.";
      }
    });
  };

  interface Accord { id: string; outil: string; resume: string; origine: string; expireLe: string }
  const drawAccords = async () => {
    try {
      const r = await api.invoke<{ attente: Accord[] }>("approbations:lister");
      accords.body.innerHTML = r.attente.length
        ? r.attente.map((d) => `<div class="memory-note" data-ap="${esc(d.id)}"><p><b>${esc(d.outil)}</b> <small>(${esc(d.origine)})</small><br>${esc(d.resume)}<br><small>Sans réponse avant ${esc(new Date(d.expireLe).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }))}, c'est refusé.</small></p><div class="memory-meta"><button class="health-button small" data-v="1">Approuver</button><button class="health-button small" data-v="0">Refuser</button></div></div>`).join("")
        : '<div class="empty">Aucune demande en attente. (Réglages → Approbation des actions sensibles.)</div>';
      accords.body.querySelectorAll<HTMLElement>("[data-ap]").forEach((n) => {
        n.querySelectorAll<HTMLButtonElement>("[data-v]").forEach((b) => (b.onclick = async () => (await api.invoke("approbations:repondre", { id: n.dataset.ap, accepte: b.dataset.v === "1" }), void drawAccords())));
      });
    } catch {
      accords.body.innerHTML = '<div class="empty">Indisponible.</div>';
    }
  };
  void drawAccords();
  setInterval(() => document.visibilityState === "visible" && void drawAccords(), 4000);

  const load = async (day?: string) => {
    void api.invoke<IdeesData>("ameliorations:lire").then(drawIdees);
    void api.invoke<ManquesData>("manques:lire").then(drawManques);
    data = await api.invoke<JournalData>("journal:lire", day);
    draw();
  };
  refresh.onclick = () => void load(data?.jour);
  // Actualisation discrète quand la page est visible.
  setInterval(() => document.visibilityState === "visible" && data && data.jour === data.jours[0] && void load(data.jour), 30_000);
  void load();
}
