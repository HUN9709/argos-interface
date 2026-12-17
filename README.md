# 인터페이스

이 저장소는 화면, 레시피 편집과 실행 제어를 담당한다. 브라우저에서 [예시 대시보드](dashboard.html)를 직접 열거나 이 폴더에서 아래 명령을 실행한다. 단독 실행에는 다른 모듈이나 API 키가 필요 없다.

```powershell
python -B run.py
python -B run.py --check
node --test tests/recipes.test.js
```

첫 명령은 대시보드를 연다. 두 번째는 브라우저 없이 화면 구성 파일만 검사하고 JSON을 출력한다. 세 번째는 Node.js 20 이상에서 레시피와 심사를 검증한다.

[운용 제어](index.html)는 통합 앱이 서비스할 때만 제어 기능이 연결된다. 파일로 열면 거래 버튼을 비활성화한다. 통합 모의 계좌와 대시보드의 예시 포트폴리오는 별개다.

[개발 지침](DEVELOPMENT.md) · [검증 시나리오](SCENARIOS.md)
