import { JsonStore, newId } from "@muscu/jarvis/src/store.js";
import { racinesCommunes } from "./recall.js";

/**
 * Ce que Jarvis ne sait pas encore faire. Quand Alex lui demande quelque chose
 * qu'il ne peut pas faire faute de fonction, d'outil ou d'accès (pas un refus
 * de sécurité), il le note ici avec ce qu'il faudrait. La page Journal les
 * liste ; un bouton en tire un cahier des charges prêt à être transmis pour
 * développer la fonction. Rien n'est développé tout seul : Jarvis ne modifie
 * jamais son propre code.
 */

export type EtatManque = "nouveau" | "transmis" | "fait" | "ignore";

export interface Manque {
  id: string;
  /** Ce qu'Alex a demandé. */
  demande: string;
  /** Ce qui manque pour le faire. */
  manque: string;
  etat: EtatManque;
  /** Nombre de fois où c'est revenu. */
  fois: number;
  premiereFois: string;
  derniereFois: string;
}

export class ManquesStore {
  private readonly store: JsonStore<Manque[]>;

  constructor(dataDir: string, private readonly maintenant: () => Date = () => new Date()) {
    this.store = new JsonStore<Manque[]>(dataDir, "manques", () => []);
  }

  liste(): Manque[] {
    return this.store
      .read()
      .filter((m) => m.etat !== "ignore")
      .sort((a, b) => (a.etat === "fait" ? 1 : 0) - (b.etat === "fait" ? 1 : 0) || b.fois - a.fois || b.derniereFois.localeCompare(a.derniereFois));
  }

  /** Note un manque ; une demande qui y ressemble (même sujet) s'ajoute au compteur au lieu de faire un doublon. */
  note(demande: string, manque: string): Manque {
    const d = demande.trim().slice(0, 300);
    const m = manque.trim().slice(0, 500);
    if (!d || !m) throw new Error("Il faut ce qu'Alex a demandé et ce qui manque pour le faire.");
    const maintenant = this.maintenant().toISOString();
    let resultat!: Manque;
    this.store.update((tous) => {
      const proche = tous.find((x) => x.etat !== "ignore" && racinesCommunes(`${x.demande} ${x.manque}`, `${d} ${m}`) >= 3);
      if (proche) {
        resultat = { ...proche, fois: proche.fois + 1, derniereFois: maintenant, etat: proche.etat === "fait" ? "nouveau" : proche.etat };
        return tous.map((x) => (x.id === proche.id ? resultat : x));
      }
      resultat = { id: newId("manque"), demande: d, manque: m, etat: "nouveau", fois: 1, premiereFois: maintenant, derniereFois: maintenant };
      return [...tous, resultat].slice(-200);
    });
    return resultat;
  }

  setEtat(id: string, etat: EtatManque): boolean {
    let trouve = false;
    this.store.update((tous) => tous.map((x) => (x.id === id ? ((trouve = true), { ...x, etat }) : x)));
    return trouve;
  }

  /** Passe les manques « nouveau » en « transmis » (une fois le cahier des charges copié). */
  marquerTransmis(ids: string[]): void {
    this.store.update((tous) => tous.map((x) => (ids.includes(x.id) && x.etat === "nouveau" ? { ...x, etat: "transmis" } : x)));
  }
}

/** Le texte à coller dans une conversation de développement. */
export function cahierDesCharges(manques: Manque[]): string {
  const a = manques.filter((m) => m.etat === "nouveau" || m.etat === "transmis");
  if (a.length === 0) return "";
  return [
    "Cahier des charges Jarvis — ce qu'il m'a manqué récemment",
    "",
    ...a.map((m, i) => `${i + 1}. ${m.demande}\n   Manque : ${m.manque}${m.fois > 1 ? `\n   Demandé ${m.fois} fois.` : ""}`),
    "",
    "Pour chacun : propose la solution la plus simple, dis ce qui est possible ou non, puis développe, teste et publie ce qui est validé.",
  ].join("\n");
}

export function phraseManque(m: Manque): string {
  return m.fois > 1 ? `Noté (c'est la ${m.fois}e fois) : ${m.manque}` : `Noté dans ta liste d'idées : ${m.manque}`;
}
