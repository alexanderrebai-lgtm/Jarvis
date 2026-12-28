import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommandResult } from "./pc.js";

/**
 * Mises à jour du PC par Jarvis : Windows, pilotes (via Windows Update) et
 * applications (winget). Il vérifie, te dit ce qu'il y a, puis installe sur
 * ta demande : point de restauration d'abord, jamais pendant un jeu, jamais de
 * redémarrage sans ton accord. Le BIOS n'est JAMAIS mis à jour par Jarvis (une
 * coupure en plein flash peut détruire la carte mère) : il lit la version et
 * t'aide à décider.
 */

export interface MajWindows {
  titre: string;
  type: "windows" | "pilote";
  kb: string;
  redemarrage: boolean;
  mo: number;
}

export interface MajAppli {
  nom: string;
  id: string;
  version: string;
  disponible: string;
  source: string;
}

export interface EtatMaj {
  windows: MajWindows[];
  pilotes: MajWindows[];
  applis: MajAppli[];
  redemarrageEnAttente: boolean;
  /** Ce qui n'a pas pu être vérifié (winget absent, Windows Update indisponible…). */
  limites: string[];
}

export type Cible = "windows" | "pilotes" | "applis" | "tout";

/** Tableau de « winget upgrade » (français ou anglais) → liste. Colonnes repérées par l'en-tête. */
export function parseWingetUpgrade(sortie: string): MajAppli[] {
  const lignes = sortie.split(/\r?\n/).map((l) => (l.split("\r").pop() ?? "").replace(/\u0008/g, "").replace(/[\u2588\u2592\u2591]+/g, ""));
  const sep = lignes.findIndex((l) => /^-{8,}\s*$/.test(l.trim()));
  if (sep < 1) return [];
  const entete = lignes[sep - 1]!;
  const debuts = [...entete.matchAll(/\S+/g)].map((m) => m.index!);
  if (debuts.length < 4) return [];
  const apps: MajAppli[] = [];
  for (const ligne of lignes.slice(sep + 1)) {
    if (!ligne.trim() || /^\d+\s/.test(ligne.trim())) break;
    const champs = debuts.map((d, i) => ligne.slice(d, debuts[i + 1] ?? undefined).trim());
    const [nom, id, version, disponible, source = ""] = champs;
    if (nom && id && version && disponible && !/\s/.test(id)) apps.push({ nom, id, version, disponible, source });
  }
  return apps;
}

const SCRIPT_VERIF_WINDOWS = `
$s = New-Object -ComObject Microsoft.Update.Session
$r = $s.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=0")
$maj = @(); foreach ($u in $r.Updates) { $maj += [pscustomobject]@{ titre = $u.Title; type = $(if ($u.Type -eq 2) { 'pilote' } else { 'windows' }); kb = ($u.KBArticleIDs -join ','); redemarrage = [bool]$u.RebootRequired; mo = [int]($u.MaxDownloadSize / 1MB) } }
$att = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')
ConvertTo-Json -Compress -Depth 4 ([pscustomobject]@{ maj = @($maj); redemarrage = $att })`;

export function parseVerifWindows(json: string): { maj: MajWindows[]; redemarrage: boolean } {
  const d = JSON.parse(json) as { maj?: MajWindows | MajWindows[] | null; redemarrage?: boolean };
  const maj = d.maj == null ? [] : Array.isArray(d.maj) ? d.maj : [d.maj];
  return { maj: maj.filter((m) => m && m.titre), redemarrage: d.redemarrage === true };
}

/** Script d'installation (exécuté en administrateur) : écrit son résultat dans un fichier. */
export function scriptInstallationWindows(types: Array<"windows" | "pilote">, fichierResultat: string): string {
  const t = types.map((x) => (x === "pilote" ? 2 : 1)).join(",");
  const f = fichierResultat.replace(/'/g, "''");
  return `
$types = @(${t})
$s = New-Object -ComObject Microsoft.Update.Session
$r = $s.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=0")
$coll = New-Object -ComObject Microsoft.Update.UpdateColl
foreach ($u in $r.Updates) { if (($types -contains [int]$u.Type) -and -not $u.InstallationBehavior.CanRequestUserInput) { if (-not $u.EulaAccepted) { $u.AcceptEula() }; [void]$coll.Add($u) } }
$res = [pscustomobject]@{ installes = [int]$coll.Count; code = 0; redemarrage = $false }
if ($coll.Count -gt 0) {
  $d = $s.CreateUpdateDownloader(); $d.Updates = $coll; [void]$d.Download()
  $i = $s.CreateUpdateInstaller(); $i.Updates = $coll; $x = $i.Install()
  $res.code = [int]$x.ResultCode; $res.redemarrage = [bool]$x.RebootRequired
}
ConvertTo-Json -Compress $res | Set-Content -Path '${f}' -Encoding UTF8`;
}

export interface ResultatInstall {
  installes: number;
  /** Code Windows Update : 2 = réussi, 3 = réussi avec erreurs, 4 = échec, 5 = annulé. */
  code: number;
  redemarrage: boolean;
}

export function phraseInstall(quoi: string, r: ResultatInstall): string {
  if (r.installes === 0) return `Rien à installer pour ${quoi}.`;
  const redem = r.redemarrage ? " Un redémarrage est nécessaire pour finir : dis-moi quand je peux redémarrer." : "";
  if (r.code === 2) return `${r.installes} mise(s) à jour installée(s) (${quoi}).${redem}`;
  if (r.code === 3) return `${r.installes} mise(s) à jour traitée(s) (${quoi}), certaines avec des erreurs : relance une vérification pour voir ce qui reste.${redem}`;
  if (r.code === 5) return `L'installation (${quoi}) a été annulée.`;
  return `L'installation (${quoi}) a échoué (code ${r.code}). Rien n'est cassé : le point de restauration reste disponible.`;
}

export function phraseEtat(e: EtatMaj): string {
  const parts: string[] = [];
  parts.push(e.windows.length ? `Windows : ${e.windows.length} mise(s) à jour (${e.windows.slice(0, 4).map((m) => m.titre.replace(/\s*\(KB\d+\)/, "")).join(" ; ")}${e.windows.length > 4 ? "…" : ""}).` : "Windows : à jour.");
  parts.push(e.pilotes.length ? `Pilotes : ${e.pilotes.length} proposé(s) par Windows Update (${e.pilotes.slice(0, 4).map((m) => m.titre).join(" ; ")}${e.pilotes.length > 4 ? "…" : ""}).` : "Pilotes : rien de proposé par Windows Update.");
  parts.push(e.applis.length ? `Applications : ${e.applis.length} à mettre à jour (${e.applis.slice(0, 8).map((a) => `${a.nom} ${a.version}→${a.disponible}`).join(", ")}${e.applis.length > 8 ? "…" : ""}).` : "Applications : à jour.");
  if (e.redemarrageEnAttente) parts.push("Un redémarrage est déjà en attente.");
  if (e.limites.length) parts.push(`Non vérifié : ${e.limites.join(" ; ")}.`);
  return parts.join(" ");
}

export interface BiosInfo {
  fabricant: string;
  version: string;
  date: string;
  carte: string;
  modele: string;
}

const SCRIPT_BIOS = `
$b = Get-CimInstance Win32_BIOS; $m = Get-CimInstance Win32_BaseBoard; $c = Get-CimInstance Win32_ComputerSystem
ConvertTo-Json -Compress ([pscustomobject]@{ fabricant = $b.Manufacturer; version = $b.SMBIOSBIOSVersion; date = ($b.ReleaseDate | Get-Date -Format 'yyyy-MM-dd'); carte = ($m.Manufacturer + ' ' + $m.Product); modele = ($c.Manufacturer + ' ' + $c.Model) })`;

export function phraseBios(b: BiosInfo): string {
  return `BIOS : version ${b.version} du ${b.date} (${b.fabricant}). Carte mère : ${b.carte.trim()}. Machine : ${b.modele.trim()}. Je ne mets JAMAIS le BIOS à jour moi-même : une coupure pendant la mise à jour peut détruire la carte mère. Pour savoir s'il y a plus récent, je cherche la page de support du fabricant et je te résume ce que ça change ; la mise à jour, c'est toi qui la lances, sur secteur, sans rien d'autre d'ouvert.`;
}

export interface MajDeps {
  /** Exécute un script PowerShell sans droits spéciaux. */
  run: (script: string, timeoutMs: number) => Promise<CommandResult>;
  /** Enveloppe un script pour l'exécuter en administrateur (Windows demande l'autorisation). */
  elevated: (script: string) => string;
  /** Un jeu tourne-t-il ? */
  jeuEnCours: () => boolean;
  tempDir?: () => string;
}

export class MiseAJour {
  constructor(private readonly d: MajDeps) {}

  async verifier(): Promise<EtatMaj> {
    const etat: EtatMaj = { windows: [], pilotes: [], applis: [], redemarrageEnAttente: false, limites: [] };
    const [wu, wg] = await Promise.all([this.d.run(SCRIPT_VERIF_WINDOWS, 180_000), this.d.run("winget upgrade --accept-source-agreements --disable-interactivity", 120_000)]);
    try {
      if (wu.code !== 0 || !wu.stdout.trim()) throw new Error(wu.stderr || "pas de réponse");
      const v = parseVerifWindows(wu.stdout.slice(wu.stdout.indexOf("{")));
      etat.windows = v.maj.filter((m) => m.type === "windows");
      etat.pilotes = v.maj.filter((m) => m.type === "pilote");
      etat.redemarrageEnAttente = v.redemarrage;
    } catch (error) {
      etat.limites.push(`Windows Update indisponible (${error instanceof Error ? error.message.slice(0, 80) : "erreur"})`);
    }
    if (wg.code === null || /n'est pas reconnu|is not recognized|CommandNotFound/i.test(wg.stderr)) etat.limites.push("winget n'est pas installé (applications non vérifiées)");
    else etat.applis = parseWingetUpgrade(wg.stdout);
    return etat;
  }

  /** Installe ce qui est demandé. Refuse pendant un jeu. Ne redémarre jamais. */
  async installer(cible: Cible, ids?: string[]): Promise<string> {
    if (this.d.jeuEnCours()) return "Un jeu tourne : je ne touche pas aux mises à jour maintenant. Dis-moi quand tu as fini de jouer.";
    const morceaux: string[] = [];
    const point = await this.d.run(this.d.elevated(`Enable-ComputerRestore -Drive "$env:SystemDrive\\" -ErrorAction SilentlyContinue; Checkpoint-Computer -Description 'Jarvis - avant mises à jour' -RestorePointType MODIFY_SETTINGS -ErrorAction Stop`), 180_000);
    morceaux.push(point.code === 0 ? "Point de restauration créé." : "Point de restauration non créé (Windows en limite un par jour) : je continue quand même.");
    if (point.code !== 0 && /refus|annul|cancel|1223/i.test(`${point.stderr}${point.stdout}`)) return `${morceaux[0]} Autorisation Windows refusée : je m'arrête là.`;

    if (cible === "windows" || cible === "pilotes" || cible === "tout") {
      const types: Array<"windows" | "pilote"> = cible === "windows" ? ["windows"] : cible === "pilotes" ? ["pilote"] : ["windows", "pilote"];
      const dir = (this.d.tempDir ?? (() => mkdtempSync(path.join(os.tmpdir(), "jarvis-maj-"))))();
      const fichier = path.join(dir, "resultat.json");
      const r = await this.d.run(this.d.elevated(scriptInstallationWindows(types, fichier)), 3_600_000);
      const quoi = types.map((t) => (t === "pilote" ? "pilotes" : "Windows")).join(" et ");
      try {
        morceaux.push(phraseInstall(quoi, JSON.parse(readFileSync(fichier, "utf8").replace(/^\uFEFF/, "")) as ResultatInstall));
      } catch {
        morceaux.push(r.code === 1223 || /annul|cancel|refus/i.test(r.stderr) ? `Autorisation Windows refusée : ${quoi} non installés.` : `Je n'ai pas pu confirmer l'installation de ${quoi}. Relance une vérification pour voir ce qui reste.`);
      } finally {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // dossier temporaire : sans importance.
        }
      }
    }
    if (cible === "applis" || cible === "tout") {
      const liste = ids?.length ? ids : (await this.verifier()).applis.map((a) => a.id);
      const ok: string[] = [];
      const ko: string[] = [];
      for (const id of liste) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(id)) {
          ko.push(`${id} (identifiant invalide)`);
          continue;
        }
        const r = await this.d.run(`winget upgrade --id '${id}' --exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity`, 900_000);
        (r.code === 0 ? ok : ko).push(r.code === 0 ? id : `${id} (code ${r.code})`);
      }
      morceaux.push(liste.length === 0 ? "Applications : rien à mettre à jour." : `Applications : ${ok.length} mise(s) à jour${ok.length ? ` (${ok.join(", ")})` : ""}${ko.length ? `, ${ko.length} en échec : ${ko.join(", ")}` : ""}.`);
    }
    return morceaux.join(" ");
  }

  async bios(): Promise<string> {
    const r = await this.d.run(SCRIPT_BIOS, 30_000);
    try {
      return phraseBios(JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as BiosInfo);
    } catch {
      return "Je n'ai pas pu lire la version du BIOS (Windows n'a pas répondu). Elle est affichée dans msinfo32 (« Version/Date du BIOS »).";
    }
  }
}
