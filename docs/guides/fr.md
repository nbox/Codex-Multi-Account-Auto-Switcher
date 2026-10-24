# Guide d’utilisation de Codex Switcher

Guides : [English](en.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

README du projet : [English](../../README.md) · [Русский](../../README.ru.md) · [简体中文](../../README.zh-Hans.md) · [Español](../../README.es.md) · [Deutsch](../../README.de.md) · [Français](../../README.fr.md) · [Português (Brasil)](../../README.pt-BR.md) · [हिन्दी](../../README.hi.md) · [日本語](../../README.ja.md) · [한국어](../../README.ko.md)

Codex Multi-Account Auto-Switcher est un gestionnaire local de comptes et un routeur tenant compte
des quotas de Codex. Utilisez des comptes qui vous appartiennent, changez explicitement de compte
ou dirigez les nouvelles tâches vers un groupe compatible. Le projet est indépendant d’OpenAI :
il ne contourne pas les quotas, n’accorde pas d’accès aux modèles et ne les exécute pas hors ligne.

## Installer et vérifier le téléchargement

Installez d’abord une application ChatGPT/Codex prise en charge et la CLI Codex. Téléchargez Switcher
depuis la page des versions indiquée dans le [README du projet](../../README.fr.md#téléchargement-et-installation),
ainsi que `SHA256SUMS.txt`. La version 1 cible macOS 26 Tahoe et Windows 11 x64 ; consultez les notes
de compatibilité de chaque version.

| Ordinateur        | Téléchargement                                                      |
| ----------------- | ------------------------------------------------------------------- |
| Mac Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| Mac Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows x64       | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

Calculez le SHA-256 du fichier téléchargé et comparez-le à son entrée dans `SHA256SUMS.txt`.
Remplacez `<version>` et, sur Mac, l’architecture selon votre ordinateur :

```sh
shasum -a 256 "codex-multi-account-auto-switcher-<version>-macos-arm64.dmg"
```

```powershell
Get-FileHash ".\codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe" -Algorithm SHA256
```

Les applications macOS portent une signature d’intégrité ad hoc, pas une signature d’éditeur de
confiance ni une notarisation. Les installateurs Windows ne sont pas signés. Après vérification,
copiez l’application Mac dans `/Applications` ou exécutez l’installateur Windows. En cas de blocage,
suivez les étapes ciblées de Gatekeeper ou SmartScreen de la
[référence d’installation en anglais](../installation.md) ; ne désactivez pas globalement la protection.

Pour Homebrew, ajoutez le tap indiqué sur la page de la version, puis lancez :

```sh
brew install --cask codex-multi-account-auto-switcher
```

Le Cask retire la quarantaine uniquement de l’application installée ; il ne crée pas de signature de confiance.

Sous Windows, le changement manuel natif et la connexion du compte d’interface en mode automatique
nécessitent tous deux ce réglage dans `%USERPROFILE%\.codex\config.toml` :

```toml
cli_auth_credentials_store = "file"
```

Conservez les autres réglages et évitez les affectations en double. Enregistrez, puis redémarrez
ChatGPT/Codex lorsqu’aucune tâche importante n’est en cours. Les identifiants d’un trousseau non
pris en charge ne sont pas remplacés silencieusement.

## Ajouter des comptes et choisir un mode

Ouvrez **Dashboard → Add account**, autorisez l’accès dans le navigateur du système, puis revenez
à Switcher. OAuth dans le navigateur conserve les identifiants de session dans un coffre local
chiffré ; Switcher n’est pas un gestionnaire de mots de passe ou de codes à deux facteurs.
**Importer un fichier d’identifiants** ajoute explicitement un fichier d’identifiants existant. Gardez ce fichier
privé. Utilisez **Test**, **Refresh quota** ou **Re-authenticate** si nécessaire. Des comptes ayant
la même adresse e-mail peuvent rester distincts si leurs espaces de travail ou droits d’accès
diffèrent. Choisissez **Settings → Language** pour la langue de l’interface, ou **System default**
pour suivre celle du système.

Dans **Integration**, choisissez :

- **Native manual :** sélectionnez un compte, puis **Use and restart Codex**. Switcher change
  son identifiant natif lorsque Codex est arrêté et conserve une valeur chiffrée pour revenir en arrière.
- **Automatic switching :** examinez la confirmation, l’avis sur la visibilité des chats et les
  réglages du groupe, puis confirmez **Enable automatic switching and restart Codex**. Sélectionner
  un onglet ne change rien à lui seul. Attendez **Connected and healthy** et laissez Switcher
  fonctionner ; fermer sa fenêtre le laisse dans la zone de notification.

Un redémarrage peut fermer toute l’application de bureau ChatGPT lorsque Codex y est intégré.
Terminez ou mettez en pause les tâches importantes avant tout changement de compte, nettoyage,
restauration ou redémarrage. Si la détection est ambiguë, suivez les instructions de redémarrage
manuel affichées ; ne supposez pas qu’une autre application a été fermée. Lors du passage de
Native manual au mode automatique, la visibilité des chats existants est préservée automatiquement
si nécessaire ; la confirmation affiche un avis, pas une case permettant de la désactiver.
L’écran distinct de connexion initiale peut afficher une option de visibilité des chats. Si elle
apparaît, gardez-la activée sauf si vous comprenez son avertissement. Les ajustements de l’historique
modifient les métadonnées du fournisseur, pas le contenu des chats, avec un instantané de récupération
vérifié.

En mode manuel natif, une connexion directe à Codex en conflit propose **Use Codex sign-in** pour
accepter cette session sans redémarrer, ou **Restore saved sign-in and restart Codex**. Si l’une
des sessions change, actualisez l’état avant de décider de nouveau. Les divergences d’identifiants
en mode automatique sont bloquées, pas adoptées silencieusement. Consultez le motif et la progression
affichés lorsqu’un renouvellement de jeton ou une récupération bloque temporairement les contrôles.
**Import from Codex** ajoute explicitement une connexion native que Switcher ne gérait pas.

## Comprendre le routage automatique

**Utiliser jusqu’à indisponibilité** réutilise un compte sain ; **Solde vérifié maximal** choisit la
capacité vérifiée la plus élevée ; **Répartir uniformément** répartit les nouvelles tâches. Choisissez
des comptes compatibles, uniquement payants, uniquement gratuits, gratuits d’abord avec les payants
en secours, ou une sélection explicite. Les forfaits inconnus ne sont pas devinés. Gardez
**Require confirmed model access** activé : le compte choisi doit déclarer l’accès à ce modèle
exact ; une entrée du catalogue de secours ne prouve pas cet accès. Switcher ne change jamais de
modèle silencieusement.

Les priorités P1–P5 sélectionnent le niveau utilisable le plus élevé avant d’appliquer la stratégie.
**Use only this account** est un verrouillage volontaire : un compte fixé indisponible ne provoque
pas de basculement silencieux. Revenez à la sélection automatique pour retirer ce verrouillage.
Le compte ayant accepté la session reste préféré tant qu’il est éligible ; sinon les requêtes sans
ancre suivent les règles de routage actuelles. Une continuation qui dépend de `previous_response_id`
nécessite son compte propriétaire vérifié et est refusée par sécurité si la propriété est inconnue
ou ne correspond pas. Switcher ne peut retirer une ancre périmée que si l’entrée complète permet
une reprise sûre par une nouvelle requête avec cette entrée.

Le mode automatique nécessite aussi un véritable **compte d’interface** natif pour les fonctions
dépendant du compte, comme la dictée. Son profil peut différer du compte utilisé par le routeur.
La sélection privilégie une réserve vérifiée, puis un compte payant dans un niveau de réserve
comparable et une priorité utilisateur plus basse. Pour les nouvelles tâches sans propriétaire,
ce compte est utilisé après les autres comptes éligibles ; les comptes fixés et la propriété
existante restent prioritaires. Avec plusieurs comptes dans le groupe, un quota restant fraîchement
vérifié de 10% ou moins bloque ce dernier recours pour préserver la capacité de l’interface. Un
compte unique peut être utilisé normalement, mais son épuisement peut toujours déclencher le
blocage natif de Codex à 0%. La politique de réserve ne garantit ni l’accès à la voix ni un travail
ininterrompu, et Switcher ne remplace pas la connexion native à la volée.

La reprise est limitée : par défaut, 100 tentatives par requête, 5 par compte, une fenêtre de
10 minutes et un intervalle de base de cinq secondes. Les réglages peuvent modifier ces bornes.
Certaines voies de reprise font légèrement varier l’attente ; un `Retry-After` fournisseur borné
peut l’allonger, mais pas dépasser l’échéance globale. Des identifiants confirmés invalides excluent
le compte. Dans les voies compatibles, un 401 peut entraîner un seul renouvellement et une nouvelle
tentative sûre avec un nouveau jeton, uniquement si Switcher gère sa rotation. Switcher ne renouvelle
pas ainsi les jetons natifs gérés par Codex. Les requêtes sûres n’ayant encore produit aucune sortie
peuvent reprendre après un échec temporaire ou utiliser un autre compte
éligible. Dès qu’une sortie est visible, qu’un outil a pu avoir un effet secondaire ou que la
propriété ou la récupération est incertaine, le rejeu sur un autre compte est refusé. Commencez un
nouveau chat plutôt que de forcer une continuation sur un autre compte. Consultez la
[référence de routage en anglais](../getting-started.md).

Pour une panne prolongée, choisissez explicitement **8h** et assez de tentatives (par exemple
**3 000** avec **10s**) ; les réglages permettent jusqu’à **5 000**. Les attentes du fournisseur et
les délais de refroidissement peuvent allonger l’intervalle. Cela concerne uniquement la requête
avec sa connexion initiale : annulation, déconnexion ou redémarrage met fin à la reprise, sans
relancer les tours terminés.

## Lire les quotas et les crédits de réinitialisation

Lorsque les vérifications sont activées, revenir à Switcher depuis n’importe quel écran
revérifie les comptes activés opérationnels. Les contrôles des 60 dernières secondes sont
réutilisés et les délais après erreur sont respectés. Un petit indicateur signale les données
anciennes et les contrôles en attente/en cours. Survolez le quota ou utilisez le clavier pour
voir l’heure des données, l’état et la première vérification possible en arrière-plan.
Cette estimation ne garantit ni la fin du contrôle ni un quota rétabli. Le focus ne supprime
pas un état nécessitant une intervention.

Les fenêtres de quota viennent du fournisseur ; tous les forfaits n’ont pas la même fenêtre de
cinq heures, hebdomadaire ou autre. Le routage utilise le pourcentage restant connu le plus
restrictif. Les noms de forfait et l’accès aux modèles sont des éléments distincts, pas des
promesses déduites du nom d’un abonnement.

Actualisez les observations périmées avant de vous y fier. Les valeurs absentes sont inconnues,
pas zéro. Les pourcentages **Pool** du mode automatique sont des équivalents de compte additionnés :
200% représente deux quotas complets répartis dans le groupe sélectionné, pas 200% sur un seul compte.
Les délais d’attente et les réinitialisations de quota peuvent exclure temporairement un compte ;
une disponibilité fraîchement confirmée lui permet de redevenir éligible.

Le réglage **Afficher les limites du groupe dans ChatGPT**, dans les paramètres, est activé par défaut.
En mode automatique, il ajoute une ligne de limites agrégées du groupe via un port DevTools de
bouclage distinct, sans authentification supplémentaire. Le bouclage n’authentifie pas l’utilisateur
du système : d’autres processus locaux peuvent se connecter à ce port, qui donne un accès de
débogage plus large, pas seulement à la ligne. Désactivez le réglage pour retirer la ligne et arrêter
ses mises à jour. Un port déjà ouvert ne se ferme qu’après un redémarrage de ChatGPT sans les
paramètres de débogage : terminez ou mettez en pause les tâches importantes, puis redémarrez ChatGPT
en toute sécurité depuis Switcher avec ce réglage désactivé. Cela peut fermer toute l’application
ChatGPT. Le routage, l’audio/la dictée natifs et les quotas affichés dans Switcher ne changent pas.

Les crédits de réinitialisation sont distincts des comptes à rebours habituels des fenêtres.
Consultez les détails du contrôle pour les dates et heures d’expiration ; plusieurs crédits ont
un badge de quantité et une liste d’expirations. Une expiration dans les 24 prochaines heures
porte un petit indicateur de flamme. Une date absente est explicitement indiquée comme inconnue.
Afficher les détails ne consomme aucun crédit. **Use reset credit** demande confirmation et dépense
un crédit limité fourni par le prestataire ; Switcher ne le dépense pas automatiquement.

## Consulter Usage et le stockage

**Usage** sépare deux sources :

- **All accounts :** activité des comptes déclarée par le fournisseur, disponible dans les deux
  modes. Elle peut être retardée ou partiellement indisponible ; les données manquantes ne sont pas remplacées par zéro.
- **Local router history :** requêtes automatiques conservées, basculements, changements de compte,
  ventilation par modèle et jour, et jetons d’entrée, d’entrée en cache, de sortie et de raisonnement.
  Le mode manuel natif ne suspend que cette collecte détaillée ; l’historique automatique antérieur reste visible.

Le budget de l’historique local est de 100 MiB par défaut ; modifiez-le dans
**Settings → Usage history storage**. La rétention retire d’abord les groupes terminés les plus
anciens. **Clear statistics** efface les enregistrements locaux de routage et de jetons, pas l’activité
du fournisseur, les comptes, identifiants, quotas, chats ou instantanés de récupération.

Dans **Storage**, analysez avant de supprimer. Les chats principaux actifs et les enregistrements
non reconnus sont protégés. Essayez d’abord le nettoyage sur des chats archivés ou des sous-agents
sans importance ; supprimer un parent archivé supprime aussi ses descendants. Gardez
**Create a recovery snapshot** activé, examinez l’aperçu exact, puis confirmez
**Clean and restart Codex**.

Un instantané sur le même disque peut continuer à occuper l’espace jusqu’à sa suppression.
**Delete without a snapshot** nécessite une confirmation supplémentaire et ne peut pas être annulé
par Switcher. Restaurer un instantané de nettoyage vérifié redémarre Codex et refuse d’écraser un
fichier de chat différent. Revenir en arrière sur l’historique est une autre opération : une
restauration exacte de l’historique d’intégration peut remplacer les chats ajoutés après sa
sauvegarde. Ne choisissez pas au hasard entre ces voies de récupération. Les fichiers actifs de
récupération de l’intégration restent protégés ; les instantanés de nettoyage externes survivent
à la désinstallation. Consultez le [nettoyage du stockage en anglais](../storage-cleanup.md) et la
[référence de récupération en anglais](../uninstall-and-recovery.md).

## Mettre à jour, déconnecter ou désinstaller

**Settings → Updates → Check** vérifie les versions ; Switcher ne télécharge ni n’installe jamais
automatiquement les mises à jour. Terminez les tâches utilisant le routeur, quittez Switcher,
vérifiez le nouveau fichier et remplacez l’application ou lancez son installateur. Avec Homebrew,
exécutez `brew update`, puis `brew upgrade --cask codex-multi-account-auto-switcher`. Les mises à
jour normales conservent les données locales. Ne revenez à une ancienne version que si les notes
confirment la compatibilité de la base de données ; ne supprimez pas les données pour contourner
un avertissement de schéma plus récent. Consultez les [mises à jour manuelles en anglais](../updates.md).

Avant de désinstaller, choisissez **Integration → Disconnect / restore native**, ou
**Restore native configuration and chats** si proposé, puis attendez **Not connected**. Ce processus
protégé restaure la référence native et la liaison ; des identifiants renouvelés ne correspondent
pas forcément octet pour octet aux anciens jetons. Le retour au mode automatique peut ensuite
installer un autre compte d’interface. Si l’interface ne démarre pas, consultez la référence de
récupération et commencez par `codex-routerctl status` et `codex-routerctl doctor`, en lecture seule.
Fermez complètement Codex et sa CLI avant les commandes modifiant les données.

Une désinstallation normale conserve les données de l’application. `--zap` de Homebrew ou la
suppression séparée du dossier de données effacent définitivement le coffre enregistré, les
réglages, journaux, historique et instantanés par défaut. Déconnectez d’abord l’intégration et
conservez les sauvegardes utiles ; ne supprimez pas les bases de données ou fichiers de session
de Codex pour réparer une connexion.

## Confidentialité et assistance sûre

Le routage local n’est pas une exécution hors ligne des modèles : les requêtes sont toujours
envoyées au fournisseur. OAuth et le renouvellement des jetons utilisent `auth.openai.com` ; les
requêtes et sondes de quota utilisent `chatgpt.com` ; les vérifications manuelles de versions
contactent le dépôt GitHub configuré. Les vérifications de version et d’historique des versions
de Codex lisent les métadonnées de `persistent.oaistatic.com`. À votre demande, les liens de
téléchargement du fournisseur, dont le Microsoft Store, s’ouvrent dans le navigateur par défaut ;
ils sont distincts de la source de mises à jour de Switcher. Le routeur et le callback OAuth
n’écoutent que sur l’interface de bouclage. Il n’y a ni analyse d’usage, ni endpoint de télémétrie,
ni base de données cloud, ni envoi automatique de rapports de plantage.

Le coffre local et l’identifiant natif de retour arrière sont chiffrés par le système d’exploitation.
L’historique Usage ne stocke ni prompts ni réponses, mais le routage traite le corps complet des
requêtes. Les gros corps peuvent occuper des fichiers temporaires privés du système contenant
des prompts ou pièces jointes ; leur nettoyage est tenté à la fin, à l’annulation ou en cas
d’échec, mais un plantage ou une défaillance du système de fichiers peut les laisser sur disque.
Les instantanés de récupération contiennent les fichiers de conversation sélectionnés. Les
journaux et exports masquent les secrets ; examinez tout ensemble de diagnostics avant de le
partager. Gardez les sauvegardes privées et ne supprimez pas l’élément du Trousseau protégeant le
coffre pour résoudre une demande d’accès.

Consultez [Confidentialité en anglais](../../PRIVACY.md) et [Sécurité en anglais](../../SECURITY.md).
Signalez les vulnérabilités via le canal de sécurité privé du dépôt, jamais avec des jetons,
chats privés ou diagnostics non expurgés dans une issue publique. Si ce canal est indisponible,
utilisez le contact de remplacement sûr indiqué dans Sécurité. Ce projet communautaire n’est
ni affilié à OpenAI, ni approuvé ou soutenu par OpenAI.
