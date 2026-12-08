[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

Guides : [English](../guides/en.md) · [Русский](../guides/ru.md) · [简体中文](../guides/zh-Hans.md) · [Español](../guides/es.md) · [Deutsch](../guides/de.md) · [Français](../guides/fr.md) · [Português (Brasil)](../guides/pt-BR.md) · [हिन्दी](../guides/hi.md) · [日本語](../guides/ja.md) · [한국어](../guides/ko.md)

<p align="center"><img src="../../apps/desktop/build/icon.png" width="112" alt="Icône de Codex Multi-Account Auto-Switcher" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">Gestionnaire de comptes local et routeur de quotas pour OpenAI Codex.</p>

<p align="center">
  <a href="https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Dernière version" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Local uniquement" />
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 ou ultérieure" /></a>
</p>

Codex Multi-Account Auto-Switcher est une application de bureau open source pour les personnes qui
utilisent plusieurs comptes ChatGPT avec OpenAI Codex. Elle rassemble la gestion des comptes, le
suivi des quotas déclarés par le fournisseur, le changement automatique selon le modèle, le
failover sûr, les statistiques de tokens, l’import de `auth.json` et le nettoyage du stockage local
de Codex sur macOS et Windows.

Par sa fonction, l’application peut être décrite comme un routeur local de comptes de type Sub2API
pour Codex : le pool de comptes, le routage selon les quotas et le failover s’exécutent sur votre
ordinateur, sans gateway hébergée. Il s’agit d’une application indépendante centrée sur Codex, et
non du projet Sub2API lui-même.

[Dernière version](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest) · [Guide d’utilisation](../guides/fr.md) · [Installation en anglais](../installation.md) · [Récupération en anglais](../uninstall-and-recovery.md)

> Ce projet communautaire est indépendant. Il n’est pas affilié à OpenAI, ni approuvé ou soutenu
> par OpenAI. Consultez les notes de sécurité et de distribution avant l’installation.

## Pourquoi ce projet

Codex utilise normalement une seule connexion native. L’application conserve plusieurs comptes de
l’utilisateur dans un coffre local chiffré et ajoute une intégration réversible. Vous pouvez garder
le changement manuel natif ou laisser le routeur choisir un compte compatible pour les nouvelles
tâches. Les comptes de session sains restent préférés ; les continuations dépendant d’une ancre
de réponse appartenant à un compte nécessitent son propriétaire vérifié.

## Fonctionnalités

- **Comptes :** OAuth dans le navigateur, import explicite de `auth.json` et d’un export OAuth
  Sub2API, stockage chiffré, identité séparée par espace de travail, réautorisation,
  activation/désactivation, renouvellement et rotation sûre.
- **Quotas :** fenêtres déclarées par le fournisseur, dont celles de cinq heures et hebdomadaires lorsqu’elles sont disponibles, compte à rebours, offre et durée restante,
  crédits de reset, capacité du pool, état et tri des comptes.
- **Deux modes :** changement automatique via le routeur loopback géré ou Native manual avec
  changement de credential et redémarrage sûr de Codex.
- **Routage :** utiliser jusqu’à indisponibilité, meilleur solde vérifié, répartition équilibrée,
  comptes compatibles, comptes Free d’abord avec les comptes payants en secours, pools payants/Free,
  liste choisie, priorités P1–P5 et vérification d’accès au modèle.
- **Reprise :** tentatives limitées par requête et par compte, intervalles de base configurables, refroidissement de quota,
  vérification du modèle, affinité de session et interdiction du replay après une sortie visible ou un effet secondaire.
- **Utilisation :** activité de tous les comptes et métriques locales du routeur pour les requêtes,
  failovers, changements de compte et tokens input, cached input, output et reasoning.
- **Versions Codex :** versions officielles actuelles et précédentes disponibles sur la plateforme,
  version installée et liens de téléchargement.
- **Nettoyage :** inspection de l’historique local, protection des chats actifs, snapshots vérifiés
  et suppression des sessions subagent ou archivées sélectionnées.
- **Diagnostic :** logs détaillés facultatifs, exports nettoyés, santé du routeur, menu de barre,
  notifications locales, lancement à la connexion, vérification manuelle et `codex-routerctl`.
- **Routage HTTP par défaut :** le mode standard utilise HTTP Responses et les vérifications de quota en arrière-plan ;
  le mode compatibilité conserve HTTP mais désactive les vérifications en arrière-plan.
- **Langues :** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 et 한국어.

## Téléchargement et installation

Ouvrez la [dernière version](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest), téléchargez le fichier de votre plateforme et
vérifiez `SHA256SUMS.txt` avant de l’ouvrir.

| Plateforme          | Fichier                                                             |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

Le tap public sera indiqué sur la page de la version. Après avoir ajouté le tap, installez le Cask :

```sh
brew install --cask codex-multi-account-auto-switcher
```

Pour supprimer l’application tout en conservant les données locales :

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

Déconnectez l’intégration avant la désinstallation. Ajoutez `--zap` uniquement pour supprimer
définitivement le coffre enregistré, les réglages, journaux et données de récupération par défaut ;
gardez les sauvegardes utiles. Consultez le [guide d’utilisation](../guides/fr.md) pour une suppression et une récupération sûres.

Homebrew fournit aussi la commande de récupération `codex-routerctl`. Le Cask retire la quarantaine
du bundle installé, sans créer de signature de confiance.

### Signature et premier lancement

Les versions n’ont pas de certificat d’éditeur de confiance ni de notarisation. Les applications
macOS ne portent qu’une signature d’intégrité ad hoc ; les installateurs Windows ne sont pas signés.
Vérifiez d’abord les sommes de contrôle ; macOS peut afficher Gatekeeper et Windows SmartScreen.
Consultez [Installation en anglais](../installation.md) pour les étapes complètes.

## Premiers pas

1. Lancez **Codex Multi-Account Auto-Switcher**.
2. Ouvrez **Dashboard → Add account** et terminez l’autorisation dans le navigateur.
3. Ajoutez les comptes que vous possédez ou importez explicitement `auth.json`.
4. Actualisez les quotas et choisissez le pool.
5. Ouvrez **Integration** et choisissez **Automatic switching** ou **Native manual**.
6. Lancez Codex et laissez Switcher actif dans la barre système.

Pour un seul compte, utilisez **Use only this account** dans Dashboard. En Native manual,
**Use and restart Codex** remplace le credential lorsque Codex est arrêté. Le changement de mode est
réversible et conserve les autres réglages de Codex. Terminez ou mettez en pause les tâches
importantes avant un redémarrage : lorsque Codex fait partie de ChatGPT, il peut fermer toute
l’application ChatGPT. Consultez le [guide d’utilisation](../guides/fr.md) pour les réserves du
compte d’interface, les conflits de jetons et la récupération.

## Fonctionnement du changement automatique

- **Utiliser jusqu’à indisponibilité** conserve un compte sain jusqu’à la confirmation d’une erreur de quota ou de débit.
- **Solde vérifié maximal** choisit le compte compatible dont la capacité vérifiée est la plus élevée ; entre deux fenêtres, le pourcentage connu le plus faible est prioritaire.
- **Répartir uniformément** fait tourner les nouvelles sessions entre les comptes éligibles.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** et **Selected accounts** définissent le pool ; un forfait inconnu n’est pas deviné.
- Les comptes sont séparés par espace de travail ou entitlement, en plus de l’adresse e-mail. Un
  abonnement Plus personnel et un compte Team ou éducation utilisant la même adresse peuvent ainsi
  conserver leurs propres quotas et priorités.
- Chaque compte possède une priorité de routage de **P1** à **P5**. Le routage automatique utilise
  d’abord le niveau de priorité disponible le plus élevé, puis applique la stratégie choisie dans
  ce niveau. Un compte prioritaire indisponible ne bloque pas les niveaux inférieurs.
- Le modèle choisi n’est jamais remplacé silencieusement. Avec la vérification activée, le compte doit déclarer l’accès au modèle exact.
- Le compte ayant accepté la session reste préféré tant qu’il est éligible ; sinon, les requêtes
  sans ancre suivent les règles de routage actuelles. Les continuations dépendant de
  `previous_response_id` nécessitent un propriétaire vérifié ; seule une reprise prouvée sûre
  avec l’entrée complète peut retirer une ancre périmée.

Les modèles sont découverts dans le catalogue Codex actif de chaque compte. En cas d’indisponibilité,
le sélecteur utilise le cache local de Codex, puis une liste de secours intégrée contenant GPT-6.1 Sol.
Ces entrées ne prouvent pas l’accès du compte et ne remplacent pas le modèle configuré. Le secours
GPT-6.1 Sol utilise les métadonnées du client Codex CLI 0.159.2, pas les limites de contexte de l’API publique.

La reprise est bornée : par défaut, 100 tentatives par requête, 5 par compte, 8 heures et un
intervalle de base de 5 secondes ; les réglages vont jusqu’à 5 000 tentatives, 10 consécutives par compte,
une fenêtre de reprise plus courte et un intervalle de base de 1 à 15 secondes. Certaines voies de reprise font légèrement
varier l’attente. Un `Retry-After` fournisseur borné peut l’allonger, mais pas dépasser l’échéance
globale. Les erreurs réseau, timeout, 5xx et capacity sont retentées. Des identifiants confirmés
invalides, un quota épuisé ou un modèle non pris en charge excluent le compte. Dans les voies
compatibles, un 401 peut entraîner un seul renouvellement et une nouvelle tentative sûre avec
un nouveau jeton, uniquement si Switcher gère sa rotation. Switcher ne renouvelle pas ainsi les
jetons natifs gérés par Codex. Après une sortie visible ou un événement d’outil, la requête n’est
pas rejouée sur un autre compte.
La reprise prolongée exige la connexion initiale : annulation, déconnexion ou redémarrage y met fin.
Elle ne relance pas les tours terminés. Voir les [réglages de reprise en anglais](../getting-started.md#priorities-ownership-and-recovery).

## Quotas et utilisation

Dashboard affiche le quota natif et, en mode Automatic, une ligne **Pool** séparée. Les pourcentages
du pool sont additionnés : `200%` représente deux quotas complets dans le pool. Une fenêtre de cinq
heures absente reste inconnue, jamais zéro.

Usage sépare deux sources :

- **All accounts :** activité de compte signalée par Codex pour tous les comptes enregistrés. Elle
  fonctionne dans les deux modes et peut inclure Native manual, mais peut être retardée et sans catégories.
- **Local router history :** données exactes des requêtes, failovers, changements de compte, modèles,
  jours et tokens input, cached input, output et reasoning observés par Automatic. Les prompts et
  réponses ne sont pas conservés ; Native manual suspend seulement cette collecte détaillée.

## Nettoyage et récupération

**Storage** mesure chats actifs, sessions subagent, archives, sauvegardes d’intégration et snapshots.
Les chats racine actifs et les enregistrements inconnus sont protégés. Le nettoyage sélectionné
peut créer un instantané vérifié d’abord ; restauration et suppression restent explicites. Si
l’interface ne démarre pas, commencez par les vérifications en lecture seule `codex-routerctl status`
et `codex-routerctl doctor`. N’exécutez `codex-routerctl disconnect` que pour déconnecter volontairement
l’intégration, après avoir complètement fermé ChatGPT/Codex et tous les processus Codex CLI,
depuis un terminal indépendant hors de ChatGPT/Codex.
Consultez [Désinstallation et récupération en anglais](../uninstall-and-recovery.md).

## Récupération

Avant de désinstaller, ouvrez **Integration → Disconnect / restore native** et attendez **Not
connected**. Si l’interface ne démarre pas, `codex-routerctl` propose `status`, `doctor`, `disconnect`
ainsi que l’analyse, l’aperçu, la restauration et l’annulation de l’historique. Homebrew l’expose
directement ; l’installation macOS l’inclut dans le bundle.

## Confidentialité et sécurité

- Les credentials sont chiffrés par le stockage sécurisé du système et restent dans le processus principal.
- Le routeur et le callback OAuth écoutent uniquement sur loopback avec une capability locale.
- L’IPC renderer, les logs et exports n’incluent ni tokens, prompts ni réponses ; les logs détaillés sont facultatifs et temporaires.
- Aucun service d’analyse, telemetry, SDK publicitaire, base cloud ou envoi automatique de crash.
- Le failover ne franchit jamais une sortie visible ou un effet secondaire.

Consultez [PRIVACY.md en anglais](../../PRIVACY.md) et [SECURITY.md en anglais](../../SECURITY.md) avant d’utiliser de vrais comptes.

## Plateformes prises en charge

- macOS 26 Tahoe : Apple Silicon et Intel
- Windows 11 : x64
- Une version actuelle de Codex prise en charge par le système d’exploitation

Linux et Windows arm64 ne font pas partie de la version 1. La compatibilité d’un build Codex est indiquée dans ses release notes.

## Documentation

- [Guide d’utilisation : comptes, quotas, confidentialité et récupération sûre](../guides/fr.md)
- [Installation et sommes de contrôle — en anglais](../installation.md)
- [Premiers pas — en anglais](../getting-started.md)
- [Mises à jour manuelles — en anglais](../updates.md)
- [Nettoyage du stockage Codex — en anglais](../storage-cleanup.md)
- [Désinstallation et récupération — en anglais](../uninstall-and-recovery.md)
- [Diagnostics de développement — en anglais](../development-diagnostics.md)
- [Contribuer — en anglais](../../CONTRIBUTING.md)
- [Changelog — en anglais](../../CHANGELOG.md)

## Développement

Prérequis : Git et Node.js `22.20.0` avec Corepack inclus. Sous macOS ou Linux :

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

Vérifications :

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Consultez [CONTRIBUTING.md en anglais](../../CONTRIBUTING.md) pour l’empaquetage, les tests de base, les diagnostics et les versions.

## Licence et absence d’affiliation

Le projet est distribué sous [GNU GPL v3 ou ultérieure](../../LICENSE). Codex, ChatGPT et OpenAI sont des marques de
leurs propriétaires respectifs. Le projet n’est pas affilié à OpenAI, ni approuvé ou soutenu par OpenAI.
