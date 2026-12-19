[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

# Codex Multi-Account Auto-Switcher

Utilisez vos comptes ChatGPT dans Codex sur macOS et Windows. Switcher affiche leurs quotas, choisit un compte compatible pour les nouvelles tâches et relance les requêtes après une panne temporaire. Vous continuez à travailler dans votre application Codex habituelle.

**[Télécharger Switcher](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)**

![Tableau de bord avec comptes de démonstration et quotas](../assets/screenshots/dashboard.png)

## Ce que vous pouvez faire avec Switcher

- **Changer de compte automatiquement ou à la main.** Définissez des priorités, choisissez un compte pour Codex ou réservez-le aux nouvelles conversations.
- **Consulter les quotas.** Voyez ce qu’il reste par compte et quand le quota se renouvelle. Si OpenAI vous accorde une réinitialisation, utilisez-la depuis le menu du compte.
- **Ajouter des comptes.** Connectez-vous dans le navigateur ou importez un fichier `auth.json`.
- **Libérer de l’espace.** Supprimez les sessions des sous-agents qui ont terminé et le cache périmé du catalogue d’extensions. Les conversations principales non archivées sont conservées.
- **Trouver les téléchargements officiels de Codex.** Consultez la version installée et ouvrez les liens disponibles pour votre ordinateur.
- **Trouver rapidement un compte.** Appuyez sur **Ctrl+F** sous Windows/Linux ou **Cmd+F** sous macOS pour rechercher dans la page actuelle ; Enter/Shift+Enter parcourt les résultats et Esc ferme la recherche.

## Téléchargement et installation

Sur la page de la version, choisissez le DMG Apple Silicon ou Intel (**macOS 26**) ou l’EXE **Windows 11 x64**. Sur Mac, glissez Switcher dans **Applications**. Sous Windows, lancez l’EXE. [Vérifier le téléchargement et traiter un avertissement système](../installation.md) (en anglais).

### Homebrew (macOS)

Si [Homebrew](https://brew.sh/) est installé, lancez cette commande dans Terminal, puis ouvrez Switcher depuis **Applications** :

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## Premiers pas

1. Installez [Codex](https://openai.com/codex/) et connectez-vous.
2. Dans Switcher, ouvrez **Tableau de bord → Ajouter un compte** et connectez-vous dans le navigateur. Répétez cette étape pour les autres comptes.
3. Ouvrez **Intégration Codex**, confirmez le changement et cliquez sur **Connecter Codex**. Si Windows demande de stocker la connexion dans un fichier local, confirmez et cliquez sur **Configurer et connecter**. Mettez vos tâches en pause avant le redémarrage.
4. Envoyez un message dans Codex. Laissez Switcher ouvert en mode automatique. [Guide en français](../guides/fr.md).

## Laisser tourner une tâche longue

Si le modèle est saturé, si OpenAI renvoie une erreur comme HTTP 502/503/504 ou si la connexion à OpenAI se coupe, Switcher relance la requête avant que Codex ne réponde ou n’utilise un outil. Quand un compte atteint sa limite, une requête compatible peut changer de compte ou attendre le renouvellement du quota si les vérifications sont actives.

Pour la nuit, ouvrez **Tableau de bord → Configurer la sélection → Fiabilité**. Réglez **8 heures**, **3 000 tentatives par requête** et **10 secondes entre les tentatives**. Laissez Codex et Switcher ouverts et empêchez la mise en veille.

<details>
<summary>Captures : sélection des comptes et paramètres</summary>

![Sélection automatique des comptes et réglages de relance](../assets/screenshots/automatic-routing.png)

![Réglages de langue, de mise à jour et de compatibilité](../assets/screenshots/settings.png)

</details>

## Si Codex ne répond pas

Ouvrez Switcher et réessayez. Si le problème persiste, déconnectez l’intégration, choisissez un compte et redémarrez Codex. [Étapes de récupération selon l’installation](../uninstall-and-recovery.md) (en anglais).

<details>
<summary>Confidentialité et sécurité</summary>

Switcher chiffre les données de connexion dans son coffre et ne collecte pas de télémétrie. Le fichier `auth.json` de Codex est séparé et non chiffré. Ne le partagez pas.

[Privacy (EN)](../PRIVACY.md) · [Security (EN)](../../.github/SECURITY.md)

</details>

[GPL-3.0-or-later](../../LICENSE). Projet indépendant, sans affiliation avec OpenAI.
