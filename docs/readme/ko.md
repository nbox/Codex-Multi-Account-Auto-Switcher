[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

<p align="center"><img src="../../apps/desktop/build/icon.png" width="112" alt="Codex Multi-Account Auto-Switcher 아이콘" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">OpenAI Codex를 위한 로컬 데스크톱 계정 관리자 및 쿼터 라우터입니다.</p>

<p align="center">
  <a href="https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="최신 릴리스" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="로컬 전용" />
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 이상" /></a>
</p>

Codex Multi-Account Auto-Switcher는 여러 ChatGPT 계정으로 OpenAI Codex를 사용하는 사람을 위한
오픈 소스 데스크톱 앱입니다. macOS와 Windows에서 계정 관리, 공급자가 보고하는 한도 모니터링,
모델 인식 자동 전환, 안전한 failover, 토큰 사용량, `auth.json` 가져오기, Codex 로컬 저장소
정리를 한 곳에서 제공합니다.

기능적으로 이 앱은 Codex를 위한 로컬 Sub2API 스타일 계정 라우터라고 설명할 수 있습니다. 계정
풀, 쿼터 기반 라우팅 및 failover가 호스팅 gateway가 아니라 사용자의 컴퓨터에서 실행됩니다.
Codex에 초점을 둔 독립 앱이며 Sub2API 프로젝트 자체는 아닙니다.

[최신 릴리스](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest) · [사용자 안내](../guides/ko.md) · [설치 상세(영어)](../installation.md) · [복구 상세(영어)](../uninstall-and-recovery.md)

> 이 프로젝트는 독립적인 커뮤니티 프로젝트입니다. OpenAI와 제휴하거나 OpenAI의 승인 또는 지원을 받지 않습니다. 설치 전에 보안 및 배포 안내를 확인하세요.

## 이 프로젝트가 필요한 이유

Codex는 보통 한 번에 하나의 네이티브 로그인만 사용합니다. 이 앱은 사용자의 여러 계정을 암호화된 로컬 저장소에 보관하고 되돌릴 수 있는 통합 계층을 추가합니다. 네이티브 수동 전환을 계속 사용하거나 새 작업을 로컬 라우터에 맡길 수 있습니다. 정상 세션 계정을 우선하며 계정 소유 응답 앵커에 의존하는 연속 요청에는 검증된 소유자가 필요합니다.

## 기능

- **계정 관리:** 브라우저 OAuth, 명시적인 `auth.json` 및 Sub2API OAuth 가져오기, 암호화된 저장,
  workspace별 계정 식별, 재인증, 활성화/비활성화, 토큰 갱신 및 안전한 credential rotation.
- **쿼터 대시보드:** 공급자가 보고하는 기간(제공되는 경우 5시간·주간), 리셋 카운트다운, 요금제와 남은 구독 기간, 리셋 크레딧, 풀 합계, 계정 상태 및 정렬.
- **두 가지 모드:** 관리되는 loopback 라우터를 통한 자동 전환 또는 안전하게 Codex credential을 바꾸고 재시작하는 Native manual.
- **자동 라우팅:** 사용할 수 없을 때까지 사용, 확인된 잔액이 가장 높은 계정, 균등 분배, 호환
  계정, 무료 계정 우선 및 유료 계정 fallback, 유료/Free 전용 풀, 선택 계정 목록, P1–P5 우선순위
  및 모델 접근 확인.
- **안전한 복구:** 요청/계정별 제한 재시도, 설정 가능한 기본 간격과 일부 경로의 작은 시간 변동, 쿼터 cooldown, 모델 확인, 세션 고정, 표시된 출력이나 부작용 이후 replay 금지.
- **사용량:** 저장된 모든 계정의 upstream 활동과 Automatic router가 관찰한 요청, failover, 계정 변경, input, cached input, output, reasoning 토큰.
- **Codex 버전:** 플랫폼에서 제공하는 현재 및 이전 공식 릴리스, 설치된 버전과 다운로드 링크.
- **저장소 정리:** 로컬 기록 확인, 활성 채팅 보호, 검증된 복구 snapshot 생성, 선택한 subagent/보관 세션 삭제.
- **진단:** 선택형 상세 로그, 비밀 정보가 제거된 진단 내보내기, 라우터 상태, 트레이 메뉴, 로컬 알림, 로그인 시 실행, 수동 업데이트 확인 및 `codex-routerctl`.
- **기본 HTTP 라우팅:** 표준 모드는 HTTP Responses와 백그라운드 할당량 확인을 사용하며,
  호환 모드는 HTTP를 유지하고 백그라운드 확인을 비활성화합니다.
- **언어:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 및 한국어.

## 다운로드 및 설치

[최신 릴리스](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)를 열고 플랫폼에 맞는 파일을 다운로드한 뒤 실행 전에 `SHA256SUMS.txt`를 확인하세요.

| 플랫폼              | 파일                                                                |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

공개 tap은 릴리스 페이지에서 안내합니다. tap을 추가한 뒤 Cask를 설치하세요.

```sh
brew install --cask codex-multi-account-auto-switcher
```

로컬 데이터를 보존하고 앱만 제거하려면:

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

먼저 통합 연결을 해제하세요. `--zap`은 저장된 보관소, 설정, 로그, 기본 복구 자료를 영구 삭제하므로 의도한 경우에만 추가하고 필요한 백업을 남기세요. [사용자 안내](../guides/ko.md)를 확인하세요.

Homebrew에는 `codex-routerctl` 복구 명령도 포함됩니다. Cask는 설치된 앱의 quarantine만 제거하며 신뢰할 수 있는 서명을 만들지는 않습니다.

### 서명과 최초 실행

릴리스에는 신뢰할 수 있는 publisher 인증서가 없고 notarization도 하지 않습니다. macOS 번들은 ad-hoc 무결성 서명만 포함합니다. 먼저 checksum을 확인하세요. macOS에서는 Gatekeeper, Windows에서는 SmartScreen이 표시될 수 있습니다. [사용자 안내](../guides/ko.md)와 [설치 상세(영어)](../installation.md)를 확인하세요.

## 처음 사용하기

1. **Codex Multi-Account Auto-Switcher**를 실행합니다.
2. **Dashboard → Add account**를 열고 브라우저에서 인증을 완료합니다.
3. 보유한 다른 계정을 추가하거나 `auth.json`을 명시적으로 가져옵니다.
4. 쿼터를 새로 고치고 사용할 풀을 선택합니다.
5. **Integration**에서 **Automatic switching** 또는 **Native manual**을 선택합니다.
6. Codex를 실행하고 Switcher를 트레이에서 계속 실행합니다.

한 계정만 사용하려면 Dashboard에서 **Use only this account**를 선택하세요. Native manual의
**Use and restart Codex**는 Codex가 정지된 동안 credential을 변경합니다. 모드 전환은 되돌릴 수 있으며 다른 Codex 설정을 보존합니다. 재시작 전에 중요한 작업을 마치거나 일시 중지하세요. Codex가 ChatGPT 안에 있으면 ChatGPT 전체가 닫힐 수 있습니다. 인터페이스 계정의 여유, 로그인 충돌, 복구는 [사용자 안내](../guides/ko.md)에 설명되어 있습니다.

## 자동 전환 방식

- **Use until unavailable:** provider가 쿼터 또는 rate-limit 오류를 확인할 때까지 정상 계정을 유지합니다.
- **Use the largest verified balance:** 확인된 용량이 가장 큰 호환 계정을 선택합니다. 서로 다른 창이 있으면 더 낮은 알려진 백분율을 사용합니다.
- **Distribute evenly:** 새 세션을 사용 가능한 계정에 분산합니다.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only**, **Selected accounts**가 풀을 정의하며 알 수 없는 요금제는 추측하지 않습니다.
- 계정은 이메일뿐 아니라 workspace 또는 entitlement 범위로도 분리됩니다. 따라서 같은 이메일의
  개인 Plus와 Team 또는 교육용 계정이 서로 다른 쿼터와 우선순위를 유지할 수 있습니다.
- 각 계정에는 **P1**부터 **P5**까지의 라우팅 우선순위가 있습니다. 자동 라우팅은 현재 사용할 수
  있는 가장 높은 우선순위 단계를 먼저 선택한 다음, 그 단계 안에서 선택한 전략을 적용합니다.
  우선순위가 높은 계정을 사용할 수 없더라도 낮은 단계는 차단되지 않습니다.
- 선택한 모델은 조용히 바뀌지 않습니다. 확인 기능을 켜면 계정이 정확한 모델에 대한 접근을 알려야 합니다.
- 수락된 세션 계정은 사용 가능할 동안 우선됩니다. 그 외 응답 앵커에 의존하지 않는 요청은 현재 라우팅 규칙을 따릅니다. `previous_response_id`에 의존하는 연속 요청에는 검증된 소유자가 필요하며 오래된 앵커는 완전한 입력으로 안전한 복구가 확인될 때만 제거합니다.

모델은 각 계정의 실시간 Codex 카탈로그에서 검색합니다. 검색이 불가능하면 모델 선택기는 Codex 로컬 캐시, 그다음 GPT-6.1 Sol을 포함한 내장 비상 목록을 사용합니다. 대체 목록은 계정 접근의 증거가 아니며 설정된 모델을 바꾸지 않습니다. GPT-6.1 Sol 대체 정보는 Codex CLI 0.159.2 클라이언트 메타데이터이며 공개 API 컨텍스트 한도가 아닙니다.

복구에는 한도가 있습니다. 기본값은 요청당 100회, 계정당 5회, 8시간, 기본 5초 간격이며 설정에서 최대 5,000회, 계정당 연속 10회, 더 짧은 복구 시간, 1~15초 간격을 지정할 수 있습니다. 일부 경로는 작은 시간 변동을 더하고, 제한된 `Retry-After`가 개별 대기를 늘릴 수 있지만 전체 기한을 넘지는 않습니다. 네트워크, timeout, 5xx, capacity 오류는 재시도합니다. 확인된 쿼터 소진, 지원하지 않는 모델, 계속 유효하지 않은 자격 증명은 계정을 제외합니다. 401 뒤에는 지원되는 Switcher 관리 세션이 토큰을 한 번 갱신하고 새 토큰으로 안전하게 재시도할 수 있습니다. Switcher가 Codex 관리 네이티브 토큰을 독자적으로 갱신하지는 않습니다. 출력이나 도구 이벤트가 표시된 뒤에는 다른 계정으로 replay하지 않습니다.
긴 복구에는 원래 연결이 필요합니다. 취소, 연결 해제 또는 재시작 시 끝나며 완료된 턴을 재개하지 않습니다. [복구 설정(영어)](../getting-started.md#priorities-ownership-and-recovery)을 참고하세요.

## 쿼터와 사용량

Dashboard에는 네이티브 계정 쿼터가 표시되며 Automatic 모드에서는 별도의 **Pool** 행이 표시됩니다. 풀 백분율은 계정 단위로 더해집니다. `200%`는 선택한 풀에 완전한 계정 쿼터 두 개가 남았다는 뜻입니다. 5시간 데이터가 없으면 0이 아니라 알 수 없음으로 표시합니다.

Usage는 두 데이터 소스를 분리합니다.

- **All accounts:** Codex가 저장된 모든 계정에 대해 보고하는 지연된 활동입니다. 두 모드에서 사용할 수 있고 Native manual 활동도 포함할 수 있지만 늦게 도착하거나 토큰 범주가 없을 수 있습니다.
- **Local router history:** Automatic을 통해 관찰한 정확한 요청, failover, 계정 변경, 모델, 일자 및 input, cached input, output, reasoning 토큰입니다. prompt와 응답은 저장하지 않으며 Native manual은 상세 수집만 중지합니다.

## 저장소 정리와 복구

**Storage**는 활성 채팅, subagent 세션, 보관 기록, 통합 백업 및 복구 snapshot을 측정합니다. 활성 최상위 채팅과 알 수 없는 레코드는 보호됩니다. 정리 전에 검증된 snapshot을 만들 수 있습니다. UI가 시작되지 않으면 읽기 전용 `codex-routerctl doctor`부터 사용하세요. 연결 해제 절차는 [사용자 안내](../guides/ko.md)와 [복구 상세(영어)](../uninstall-and-recovery.md)를 확인하세요.

## 복구

제거 전에 **Integration → Disconnect / restore native**를 열고 **Not connected** 상태를 기다리세요. UI가 시작되지 않으면 포함된 `codex-routerctl`의 `status`, `doctor`, `disconnect`와 기록 확인·미리보기·복원·되돌리기 명령을 사용할 수 있습니다. Homebrew에서는 직접 실행할 수 있고 macOS 설치본에서는 앱 bundle 안에 있습니다.

## 개인정보 보호와 보안

- Credential은 운영체제의 보안 저장소에 암호화되어 저장되며 main process에서만 사용됩니다.
- Router와 OAuth callback은 loopback에서만 수신하고 로컬 capability를 사용합니다.
- Renderer IPC, 로그, 진단 내보내기에 token, prompt, 응답이 들어가지 않습니다. 상세 로그는 선택 사항이며 시간 제한이 있습니다.
- analytics, telemetry, 광고 SDK, 클라우드 데이터베이스, 자동 crash 업로드가 없습니다.
- 자동 failover는 표시된 출력이나 부작용의 경계를 넘지 않습니다.

실제 계정을 사용하기 전에 [사용자 안내](../guides/ko.md)의 개인정보 설명과 [PRIVACY.md(영어)](../../PRIVACY.md), [SECURITY.md(영어)](../../SECURITY.md)를 읽으세요.

## 지원 플랫폼

- macOS 26 Tahoe: Apple Silicon 및 Intel
- Windows 11: x64
- 운영체제가 지원하는 최신 Codex 릴리스

Linux와 Windows arm64 패키지는 version 1에 포함되지 않습니다. Codex 빌드별 호환성은 release notes에 기록됩니다.

## 문서

- [사용자 안내: 계정, 한도, 개인정보, 복구](../guides/ko.md)
- [설치 및 checksum(영어)](../installation.md)
- [초기 설정 상세(영어)](../getting-started.md)
- [수동 업데이트(영어)](../updates.md)
- [Codex 저장소 정리(영어)](../storage-cleanup.md)
- [제거 및 복구(영어)](../uninstall-and-recovery.md)
- [개발 진단(영어)](../development-diagnostics.md)
- [기여하기(영어)](../../CONTRIBUTING.md)
- [변경 기록(영어)](../../CHANGELOG.md)

## 개발

Git과 Corepack이 포함된 Node.js `22.20.0`이 필요합니다.

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

검사:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

패키징, smoke test, 진단 및 릴리스는 [CONTRIBUTING.md(영어)](../../CONTRIBUTING.md)를 참고하세요.

## 라이선스 및 비제휴

이 프로젝트는 [GNU GPL v3 이상](../../LICENSE)으로 배포됩니다. Codex, ChatGPT, OpenAI는 각 소유자의 상표입니다. 이 프로젝트는 OpenAI와 제휴하거나 OpenAI의 승인 또는 지원을 받지 않습니다.
