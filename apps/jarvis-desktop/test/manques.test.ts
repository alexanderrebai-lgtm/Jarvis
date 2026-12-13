import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ManquesStore, cahierDesCharges, phraseManque } from "../src/main/manques.js";

const nouveau = () => new ManquesStore(mkdtempSync(path.join(os.tmpdir(), "manques-")));

describe("manques", () => {
  it("note un manque et refuse une note vide", () => {
    const s = nouveau();
    const m = s.note("Mets mes factures EDF dans un tableur", "Aucun accès aux espaces clients des fournisseurs d'énergie");
    expect(m).toMatchObject({ etat: "nouveau", fois: 1 });
    expect(() => s.note("  ", "x")).toThrow(/Il faut/);
    expect(s.liste()).toHaveLength(1);
  });

  it("regroupe une demande qui revient au lieu de faire un doublon", () => {
    const s = nouveau();
    s.note("Télécharge mes factures EDF chaque mois", "Pas d'accès à l'espace client EDF pour télécharger les factures");
    const encore = s.note("Récupère mes factures EDF", "Pas d'accès à l'espace client EDF pour télécharger les factures");
    expect(s.liste()).toHaveLength(1);
    expect(encore.fois).toBe(2);
    expect(phraseManque(encore)).toContain("2e fois");
  });

  it("garde deux demandes différentes séparées", () => {
    const s = nouveau();
    s.note("Réserve un restaurant", "Pas de connecteur de réservation");
    s.note("Contrôle mon aspirateur robot", "Aucun connecteur pour cette marque d'aspirateur");
    expect(s.liste()).toHaveLength(2);
  });

  it("gère les états : ignoré disparaît, fait passe en bas, une récidive rouvre", () => {
    const s = nouveau();
    const a = s.note("Réserve un restaurant", "Pas de connecteur de réservation de restaurants");
    const b = s.note("Contrôle mon aspirateur robot", "Aucun connecteur pour cette marque d'aspirateur robot");
    s.setEtat(a.id, "fait");
    expect(s.liste().map((m) => m.id)).toEqual([b.id, a.id]);
    s.setEtat(b.id, "ignore");
    expect(s.liste().map((m) => m.id)).toEqual([a.id]);
    s.note("Réserve un restaurant ce soir", "Pas de connecteur de réservation de restaurants");
    expect(s.liste()[0]).toMatchObject({ id: a.id, etat: "nouveau", fois: 2 });
  });

  it("écrit un cahier des charges des manques ouverts, et le passe en « transmis »", () => {
    const s = nouveau();
    expect(cahierDesCharges(s.liste())).toBe("");
    const a = s.note("Réserve un restaurant", "Pas de connecteur de réservation");
    const cahier = cahierDesCharges(s.liste());
    expect(cahier).toContain("1. Réserve un restaurant");
    expect(cahier).toContain("Manque : Pas de connecteur de réservation");
    s.marquerTransmis([a.id]);
    expect(s.liste()[0]!.etat).toBe("transmis");
    s.setEtat(a.id, "fait");
    expect(cahierDesCharges(s.liste())).toBe("");
  });
});
