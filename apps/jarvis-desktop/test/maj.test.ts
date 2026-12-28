import { describe, expect, it } from "vitest";
import { MiseAJour, parseVerifWindows, parseWingetUpgrade, phraseBios, phraseEtat, phraseInstall, scriptInstallationWindows } from "../src/main/maj.js";
import { exigeApprobation } from "../src/main/approbations.js";

const FR = `Nom                       ID                       Version      Disponible   Source
-------------------------------------------------------------------------------
Mozilla Firefox (x64 fr)  Mozilla.Firefox          120.0        121.0        winget
7-Zip 23.01 (x64)         7zip.7zip                23.01        24.07        winget
Discord                   Discord.Discord          1.0.9020     1.0.9030     winget
3 mises à niveau disponibles.
`;
const EN = `\r   - \r  \rName    Id         Version  Available  Source
----------------------------------------------
Git     Git.Git    2.43.0   2.45.1     winget
1 upgrades available.
`;

describe("winget", () => {
  it("lit le tableau français", () => {
    const apps = parseWingetUpgrade(FR);
    expect(apps.map((a) => [a.nom, a.id, a.version, a.disponible])).toEqual([
      ["Mozilla Firefox (x64 fr)", "Mozilla.Firefox", "120.0", "121.0"],
      ["7-Zip 23.01 (x64)", "7zip.7zip", "23.01", "24.07"],
      ["Discord", "Discord.Discord", "1.0.9020", "1.0.9030"],
    ]);
  });
  it("lit le tableau anglais, malgré la barre de progression", () => {
    expect(parseWingetUpgrade(EN)).toEqual([{ nom: "Git", id: "Git.Git", version: "2.43.0", disponible: "2.45.1", source: "winget" }]);
  });
  it("rend une liste vide quand tout est à jour ou que winget ne répond pas", () => {
    expect(parseWingetUpgrade("Aucune mise à niveau disponible.\n")).toEqual([]);
    expect(parseWingetUpgrade("")).toEqual([]);
  });
});

describe("Windows Update", () => {
  it("lit la réponse, avec un seul élément ou aucun", () => {
    expect(parseVerifWindows('{"maj":{"titre":"KB1","type":"windows","kb":"1","redemarrage":true,"mo":50},"redemarrage":false}').maj).toHaveLength(1);
    expect(parseVerifWindows('{"maj":[],"redemarrage":true}')).toEqual({ maj: [], redemarrage: true });
    expect(parseVerifWindows('{"maj":null}')).toEqual({ maj: [], redemarrage: false });
  });
  it("le script d'installation cible les bons types et protège le chemin du résultat", () => {
    expect(scriptInstallationWindows(["pilote"], "C:\\t\\r.json")).toContain("$types = @(2)");
    expect(scriptInstallationWindows(["windows", "pilote"], "C:\\t\\r.json")).toContain("$types = @(1,2)");
    expect(scriptInstallationWindows(["windows"], "C:\\it's\\r.json")).toContain("C:\\it''s\\r.json");
  });
  it("formule les résultats", () => {
    expect(phraseInstall("Windows", { installes: 0, code: 0, redemarrage: false })).toMatch(/Rien à installer/);
    expect(phraseInstall("Windows", { installes: 2, code: 2, redemarrage: true })).toMatch(/redémarrage est nécessaire/);
    expect(phraseInstall("pilotes", { installes: 1, code: 4, redemarrage: false })).toMatch(/échoué/);
  });
  it("résume l'état", () => {
    const t = phraseEtat({ windows: [], pilotes: [], applis: [{ nom: "Git", id: "Git.Git", version: "1", disponible: "2", source: "winget" }], redemarrageEnAttente: true, limites: ["winget absent"] });
    expect(t).toContain("Windows : à jour.");
    expect(t).toContain("Git 1→2");
    expect(t).toContain("redémarrage est déjà en attente");
    expect(t).toContain("Non vérifié");
  });
});

describe("MiseAJour", () => {
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "", timedOut: false });
  const faire = (jeu: boolean, run: (s: string) => ReturnType<typeof ok>) => new MiseAJour({ run: async (s) => run(s), elevated: (s) => `ELEVE:${s}`, jeuEnCours: () => jeu });

  it("refuse d'installer pendant un jeu, sans rien lancer", async () => {
    let appels = 0;
    const m = faire(true, () => (appels++, ok()));
    expect(await m.installer("tout")).toMatch(/Un jeu tourne/);
    expect(appels).toBe(0);
  });

  it("vérifie en séparant Windows, pilotes et applis", async () => {
    const m = faire(false, (s) => (s.includes("winget") ? ok(FR) : ok('{"maj":[{"titre":"Mise à jour cumulative","type":"windows","kb":"1","redemarrage":true,"mo":300},{"titre":"NVIDIA pilote","type":"pilote","kb":"","redemarrage":false,"mo":600}],"redemarrage":false}')));
    const e = await m.verifier();
    expect([e.windows.length, e.pilotes.length, e.applis.length, e.limites.length]).toEqual([1, 1, 3, 0]);
  });

  it("signale ce qu'il n'a pas pu vérifier au lieu de dire « à jour »", async () => {
    const m = new MiseAJour({ run: async (s) => (s.includes("winget") ? { code: null, stdout: "", stderr: "winget n'est pas reconnu", timedOut: false } : { code: 1, stdout: "", stderr: "erreur COM", timedOut: false }), elevated: (s) => s, jeuEnCours: () => false });
    const e = await m.verifier();
    expect(e.limites).toHaveLength(2);
    expect(phraseEtat(e)).toContain("Non vérifié");
  });

  it("crée un point de restauration d'abord, et refuse les identifiants d'application douteux", async () => {
    const scripts: string[] = [];
    const m = faire(false, (s) => (scripts.push(s), ok()));
    const r = await m.installer("applis", ["Git.Git", "x'; Remove-Item C:\\ -Recurse; '"]);
    expect(scripts[0]).toContain("Checkpoint-Computer");
    expect(scripts.some((s) => s.includes("Remove-Item"))).toBe(false);
    expect(r).toContain("1 mise(s) à jour (Git.Git)");
    expect(r).toContain("identifiant invalide");
  });

  it("s'arrête si l'autorisation Windows est refusée", async () => {
    const m = faire(false, () => ({ code: 1223, stdout: "", stderr: "L'opération a été annulée par l'utilisateur (cancel)", timedOut: false }));
    expect(await m.installer("windows")).toMatch(/refusée/);
  });

  it("lit le BIOS sans jamais proposer de le flasher", async () => {
    const m = faire(false, () => ok('{"fabricant":"American Megatrends","version":"2803","date":"2024-02-01","carte":"ASUSTeK PRIME B650","modele":"System Product Name"}'));
    const t = await m.bios();
    expect(t).toContain("2803");
    expect(t).toMatch(/JAMAIS/);
    expect(phraseBios({ fabricant: "x", version: "1", date: "d", carte: "c", modele: "m" })).toContain("toi qui la lances");
  });

  it("l'installation est soumise à l'approbation quand elle est activée", () => {
    expect(exigeApprobation("tout", "pc_mises_a_jour_installer", "conversation")).toBe(true);
    expect(exigeApprobation("off", "pc_mises_a_jour_installer", "conversation")).toBe(false);
  });
});
