[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

# Codex Multi-Account Auto-Switcher

macOS와 Windows의 Codex에서 여러 ChatGPT 계정을 함께 사용하세요. Switcher는 계정별 잔여 한도를 보여 주고, 새 작업에 쓸 계정을 고르고, 일시적인 오류가 나면 요청을 다시 시도합니다. 작업은 기존 Codex 앱에서 계속합니다.

**[Switcher 다운로드](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)**

![데모 계정과 한도를 표시하는 대시보드](../assets/screenshots/dashboard.png)

## Switcher로 할 수 있는 일

- **계정을 자동 또는 수동으로 전환합니다.** 우선순위를 정하거나 Codex에서 쓸 계정을 직접 고르거나 새 채팅에만 계정을 고정합니다.
- **한도를 확인합니다.** 계정별 잔여 한도와 갱신 시간을 볼 수 있습니다. OpenAI에서 재설정 기회를 받았다면 계정 메뉴에서 사용하세요.
- **계정을 추가합니다.** 브라우저에서 로그인하거나 저장된 `auth.json`을 가져옵니다.
- **디스크 공간을 확보합니다.** 완료된 하위 에이전트 세션과 오래된 플러그인 카탈로그 캐시를 지웁니다. 보관하지 않은 기본 채팅은 삭제되지 않습니다.
- **Codex 공식 버전을 찾습니다.** 설치된 버전을 확인하고 컴퓨터에 맞는 공식 다운로드를 엽니다.
- **계정을 빠르게 찾습니다.** Windows/Linux에서는 **Ctrl+F**, macOS에서는 **Cmd+F**를 눌러 현재 페이지를 검색하세요. Enter/Shift+Enter로 일치 항목을 이동하고 Esc로 검색을 닫습니다.

## 다운로드 및 설치

릴리스 페이지에서 Apple Silicon 또는 Intel용 DMG(**macOS 26**)나 **Windows 11 x64**용 EXE를 고릅니다. Mac에서는 Switcher를 **응용 프로그램**으로 옮기고, Windows에서는 EXE를 실행하세요. [파일 확인과 시스템 경고 처리](../installation.md)(영어).

### Homebrew (macOS)

[Homebrew](https://brew.sh/)가 설치되어 있다면 터미널에서 다음 명령을 실행한 뒤 **응용 프로그램**에서 Switcher를 여세요.

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## 처음 사용하기

1. [Codex](https://openai.com/codex/)를 설치하고 로그인합니다.
2. Switcher에서 **대시보드 → 계정 추가**를 열고 브라우저에서 로그인하세요. 다른 계정도 같은 방식으로 추가합니다.
3. **Codex 연동**에서 변경 내용을 확인한 뒤 **Codex 연결**을 누르세요. Windows에서 로컬 파일 저장을 요구하면 동의하고 **설정 및 연결**을 누르세요. Codex를 다시 시작하기 전에 작업을 일시 중지하세요.
4. Codex에서 메시지를 보냅니다. 자동 전환을 사용하는 동안 Switcher를 켜 두세요. [한국어 안내](../guides/ko.md).

## 오래 걸리는 작업 계속 실행하기

모델이 혼잡하거나 OpenAI에서 HTTP 502/503/504 등의 오류가 발생하거나 OpenAI 연결이 잠시 끊기면, Codex가 답변이나 도구 실행을 시작하기 전에 다시 시도합니다. 한도가 소진되면 전환 가능한 요청을 다른 계정으로 보내거나, 한도 확인이 켜져 있을 때 한도가 갱신될 때까지 기다릴 수 있습니다.

밤새 실행할 때는 **대시보드 → 선택 방식 설정 → 안정성**을 열고 **8시간**, **요청당 3,000회**, **재시도 간격 10초**로 설정합니다. Codex와 Switcher를 켜 두고 컴퓨터가 잠자기 상태로 들어가지 않게 합니다.

<details>
<summary>화면 예시: 계정 선택과 설정</summary>

![자동 계정 선택과 재시도 설정](../assets/screenshots/automatic-routing.png)

![언어, 업데이트, 호환성 설정](../assets/screenshots/settings.png)

</details>

## Codex가 응답하지 않을 때

Switcher를 열고 메시지를 다시 보내세요. 여전히 안 된다면 연동을 해제하고 계정을 고른 뒤 Codex를 다시 시작합니다. [설치 방식별 복구 방법](../uninstall-and-recovery.md)(영어).

<details>
<summary>개인정보 보호와 보안</summary>

Switcher는 자체 저장소의 로그인 정보를 암호화하고 텔레메트리를 수집하지 않습니다. Codex의 `auth.json`은 별도 파일로 암호화되지 않습니다. 공유하지 마세요.

[Privacy (EN)](../PRIVACY.md) · [Security (EN)](../../.github/SECURITY.md)

</details>

[GPL-3.0-or-later](../../LICENSE). OpenAI와 제휴하지 않은 독립 프로젝트입니다.
