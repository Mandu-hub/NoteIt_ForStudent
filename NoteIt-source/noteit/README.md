# 노트잇 (NoteIt)

중·고등학생용 태블릿 필기 공부 앱 (안드로이드, S펜 지원).

## APK 만드는 법 (셋 중 하나)
1. **GitHub Actions**: 이 폴더를 GitHub 저장소에 올리면 Actions 탭에서 자동으로 `NoteIt.apk` 가 만들어집니다 (Artifacts에서 다운로드).
2. **Android Studio**: 폴더 열기 → Build → Build APK(s).
3. **명령줄**: Android SDK(platforms;android-34, build-tools;34.0.0)와 JDK 17 이상 설치 후 `ANDROID_HOME=... ./build-apk.sh`

## 구조
- `app/src/main/java/.../MainActivity.java` — 저장소·파일 선택·내보내기·백업 (네이티브)
- `app/src/main/assets/www/` — 필기 엔진과 화면 전체 (HTML/JS)
