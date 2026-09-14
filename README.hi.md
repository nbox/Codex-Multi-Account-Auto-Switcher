[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-Hans.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português (Brasil)](README.pt-BR.md) · [हिन्दी](README.hi.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

<p align="center"><img src="apps/desktop/build/icon.png" width="112" alt="Codex Multi-Account Auto-Switcher आइकन" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">OpenAI Codex के लिए स्थानीय डेस्कटॉप अकाउंट मैनेजर और कोटा राउटर।</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="नवीनतम रिलीज़" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="केवल स्थानीय" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 या बाद का संस्करण" /></a>
</p>

Codex Multi-Account Auto-Switcher एक open-source डेस्कटॉप ऐप है, जो कई ChatGPT अकाउंट के साथ
OpenAI Codex इस्तेमाल करने वालों के लिए बनाया गया है। इसमें अकाउंट प्रबंधन, पाँच घंटे और साप्ताहिक
कोटा, मॉडल के अनुसार ऑटो स्विचिंग, सुरक्षित failover, token statistics, `auth.json` import और
macOS तथा Windows पर स्थानीय Codex storage cleanup एक ही जगह मिलते हैं।

कार्यात्मक रूप से, इसे Codex के लिए local Sub2API-style account router कहा जा सकता है: account pool,
quota-aware routing और failover किसी hosted gateway पर नहीं, आपके कंप्यूटर पर चलते हैं। यह Codex-
केंद्रित स्वतंत्र ऐप है, Sub2API प्रोजेक्ट स्वयं नहीं।

[नवीनतम रिलीज़](../../releases/latest) · [इंस्टॉलेशन](docs/installation.md) · [शुरुआत](docs/getting-started.md) · [रिकवरी](docs/uninstall-and-recovery.md)

> यह स्वतंत्र community project है। इसका OpenAI से कोई संबंध, समर्थन या अनुमोदन नहीं है। इंस्टॉल
> करने से पहले security और distribution जानकारी पढ़ें।

## स्क्रीनशॉट

README में अंतिम रिलीज़ बिल्ड के स्क्रीनशॉट के लिए दो स्थान रखे गए हैं। visual review पूरा होने पर
नीचे के विवरण को `docs/assets/screenshots/` की images से बदलें।

| Dashboard                                                                 | Automatic switching                                                                        |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| अकाउंट नाम, plan, पाँच घंटे और साप्ताहिक quota, reset और account actions। | account pool, model compatibility, retry budget, router health और वास्तविक active account। |

## यह प्रोजेक्ट क्यों

Codex सामान्यतः एक native sign-in इस्तेमाल करता है। यह ऐप उपयोगकर्ता के कई अकाउंट को encrypted
local vault में रखता है और reversible integration layer देता है। आप native manual switching जारी रख
सकते हैं या नए session के लिए compatible account चुनने का काम local router को दे सकते हैं; continuation
उसी account पर रहती है जिसने उसे स्वीकार किया।

## सुविधाएँ

- **अकाउंट:** browser OAuth, स्पष्ट `auth.json` और Sub2API OAuth import, encrypted storage,
  workspace के अनुसार अलग account identity, re-authentication, enable/disable, token refresh और
  सुरक्षित credential rotation।
- **Quota dashboard:** पाँच घंटे और weekly window, reset countdown, subscription plan और remaining time, reset credits, pool total, health और sorting।
- **दो modes:** managed loopback router के जरिए Automatic switching या Codex credential बदलने वाला Native manual mode।
- **Routing:** use until unavailable, highest verified balance, distribute evenly, compatible
  accounts, free accounts first with paid fallback, paid-only/free-only pools, selected accounts,
  P1–P5 priority और model-access check।
- **Recovery:** request और account पर bounded retries, fixed retry intervals, quota cooldown, model check, session affinity और visible output या side effect के बाद no-replay।
- **Usage:** सभी saved accounts की upstream activity और local router की requests, failovers, account changes, input, cached input, output और reasoning token metrics।
- **Codex versions:** platform पर उपलब्ध वर्तमान और पुराने official releases, installed version और download links।
- **Storage cleanup:** local history की जाँच, active chats की सुरक्षा, verified recovery snapshots और चुने हुए subagent/archive sessions को हटाना।
- **Diagnostics:** opt-in detailed logs, redacted exports, router health, tray menu, local notifications, launch at login, manual updates और `codex-routerctl`।
- **Compatibility mode:** WebSocket Responses या background quota probes में समस्या वाली Codex builds के लिए HTTP-only fallback।
- **भाषाएँ:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 और 한국어।

## डाउनलोड और इंस्टॉल

[नवीनतम रिलीज़](../../releases/latest) खोलें, अपने platform की file डाउनलोड करें और खोलने से पहले
`SHA256SUMS.txt` verify करें।

| Platform            | File                                                                |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

Public tap का link release page पर दिया जाएगा। tap जोड़ने के बाद Cask इंस्टॉल करें:

```sh
brew install --cask codex-multi-account-auto-switcher
```

ऐप और Homebrew data हटाने के लिए:

```sh
brew uninstall --cask --zap codex-multi-account-auto-switcher
```

Homebrew में `codex-routerctl` recovery command भी शामिल है। Cask केवल installed app की quarantine
हटाता है; trusted signature नहीं बनाता।

### Signature और पहला launch

Release files में trusted publisher certificate या notarization नहीं है। macOS bundles में केवल
ad-hoc integrity signature है। पहले checksum verify करें; macOS Gatekeeper और Windows SmartScreen
दिखा सकते हैं। पूरे steps [Installation](docs/installation.md) में हैं।

## पहली बार उपयोग

1. **Codex Multi-Account Auto-Switcher** शुरू करें।
2. **Dashboard → Add account** खोलकर browser में authorization पूरा करें।
3. अपने बाकी accounts जोड़ें या `auth.json` स्पष्ट रूप से import करें।
4. Quota refresh करें और pool चुनें।
5. **Integration** खोलें और **Automatic switching** या **Native manual** चुनें।
6. Codex शुरू करें और Switcher को tray में चलने दें।

एक account को lock करने के लिए Dashboard पर **Use only this account** चुनें। Native manual mode में
**Use and restart Codex** Codex के बंद होने पर credential बदलता है। Mode बदलना reversible है और
बाकी Codex settings सुरक्षित रहती हैं।

## Automatic switching कैसे काम करता है

- **Use until unavailable** provider के quota या rate-limit error की पुष्टि तक स्वस्थ account रखता है।
- **Highest verified balance** सबसे अधिक verified capacity वाले compatible account को चुनता है; अलग windows में कम ज्ञात percentage को प्राथमिकता मिलती है।
- **Distribute evenly** नए sessions को eligible accounts में बाँटता है।
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** और **Selected accounts** pool तय करते हैं; unknown plan का अनुमान नहीं लगाया जाता।
- Email के साथ workspace या entitlement के आधार पर भी accounts अलग रखे जाते हैं। इसलिए एक ही email
  वाला personal Plus और Team या education account अपनी quota और priority अलग रख सकते हैं।
- हर account की routing priority **P1** से **P5** तक होती है। Automatic routing पहले सबसे ऊँचा
  उपलब्ध priority tier चुनता है और फिर उसी tier में selected strategy लागू करता है। कोई high-priority
  account unavailable हो तो वह lower tiers को block नहीं करता।
- चुना गया model चुपचाप नहीं बदला जाता। Confirmation चालू होने पर account को वही exact model उपलब्ध होना चाहिए।
- Session उसी account से जुड़ा रहता है; account-owned anchor वाली continuation move नहीं होती।

Recovery सीमित है: default 100 attempts/request, 5/account, 10 minutes और fixed 5-second interval है;
settings में अधिकतम 200 attempts, 10/account, 30 minutes और 1–15-second interval चुना जा सकता है।
Provider का bounded `Retry-After` किसी एक wait को बढ़ा सकता है। Network, timeout, 5xx और capacity पर
retry होता है। Invalid credential, confirmed quota exhaustion या unsupported model account को तुरंत
छोड़ देते हैं। Visible output या tool event के बाद दूसरे account पर request replay नहीं होती।

## Quota और usage

Dashboard native quota और Automatic mode में अलग **Pool** row दिखाता है। Pool percentages जोड़े जाते
हैं: `200%` का अर्थ चुने हुए pool में दो पूरे account quotas हैं। Missing five-hour data unknown दिखता
है, zero नहीं।

Usage में दो स्रोत अलग हैं:

- **All accounts:** Codex द्वारा सभी saved accounts के लिए दी गई activity। दोनों modes में उपलब्ध है और Native manual activity भी शामिल हो सकती है, लेकिन देर से आ सकती है और token categories न हों।
- **Local router history:** Automatic mode से मिली exact requests, failovers, account changes, models, days और input, cached input, output, reasoning tokens। Prompts या responses नहीं रखे जाते; Native manual केवल detailed collection रोकता है।

## Storage cleanup और recovery

**Storage** active chats, subagent sessions, archive, integration backups और recovery snapshots मापता
है। Active top-level chats और unknown records सुरक्षित रहते हैं। Cleanup से पहले verified snapshot बनाया
जा सकता है। UI शुरू न हो तो `codex-routerctl doctor` और `codex-routerctl disconnect` चलाएँ।
[Uninstall and recovery](docs/uninstall-and-recovery.md) देखें।

## Recovery

Uninstall से पहले **Integration → Disconnect / restore native** खोलें और **Not connected** status की
प्रतीक्षा करें। UI शुरू न हो तो bundled `codex-routerctl` में `status`, `doctor`, `disconnect` और
history assess, preview, restore तथा reverse commands उपलब्ध हैं। Homebrew में command सीधे मिलता है;
macOS app में यह bundle के अंदर है।

## Privacy और security

- Credentials system secure storage में encrypted रहते हैं और main process में ही उपयोग होते हैं।
- Router और OAuth callback केवल loopback पर सुनते हैं और local capability का उपयोग करते हैं।
- Renderer IPC, logs और diagnostics में tokens, prompts या responses नहीं होते; detailed logs opt-in और time-limited हैं।
- Analytics, telemetry, advertising SDK, cloud database या automatic crash upload नहीं है।
- Automatic failover visible output या side effect की सीमा पार नहीं करता।

वास्तविक accounts इस्तेमाल करने से पहले [PRIVACY.md](PRIVACY.md) और [SECURITY.md](SECURITY.md) पढ़ें।

## समर्थित platforms

- macOS 26 Tahoe: Apple Silicon और Intel
- Windows 11: x64
- Operating system द्वारा समर्थित current Codex release

Linux और Windows arm64 version 1 में शामिल नहीं हैं। किसी Codex build की compatibility उसकी release notes में दी जाती है।

## Documentation

- [Installation और checksum](docs/installation.md)
- [Getting started](docs/getting-started.md)
- [Manual updates](docs/updates.md)
- [Codex storage cleanup](docs/storage-cleanup.md)
- [Uninstall और recovery](docs/uninstall-and-recovery.md)
- [Development diagnostics](docs/development-diagnostics.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Development

आवश्यकता: Git और Corepack सहित Node.js `22.20.0`:

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

Checks:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Packaging, smoke tests, diagnostics और releases के लिए [CONTRIBUTING.md](CONTRIBUTING.md) देखें।

## License और non-affiliation

यह project [GNU GPL v3 या बाद के संस्करण](LICENSE) के अंतर्गत है। Codex, ChatGPT और OpenAI अपने-अपने owners के
trademarks हैं। यह project OpenAI से affiliated, endorsed या supported नहीं है।
