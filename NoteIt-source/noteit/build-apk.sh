#!/usr/bin/env bash
# Gradle 없이 Android SDK 도구만으로 APK 빌드 (ANDROID_HOME 필요: platforms;android-34, build-tools;34.0.0)
set -euo pipefail
SDK=${ANDROID_HOME:?ANDROID_HOME 를 설정하세요}
BT=$SDK/build-tools/34.0.0; JAR=$SDK/platforms/android-34/android.jar
cd "$(dirname "$0")"; M=app/src/main; O=build; rm -rf $O; mkdir -p $O/res $O/classes $O/dex
sed 's#<manifest #<manifest package="com.noteit.app" #' $M/AndroidManifest.xml > $O/AndroidManifest.xml
$BT/aapt2 compile --dir $M/res -o $O/res.zip
$BT/aapt2 link -o $O/base.apk -I $JAR --manifest $O/AndroidManifest.xml -A $M/assets \
  --min-sdk-version 29 --target-sdk-version 34 --version-code 1 --version-name 1.0.0 -0 woff2 -0 pdf $O/res.zip
javac --release 17 -classpath $JAR -d $O/classes $(find $M/java -name '*.java')
$BT/d8 --release --min-api 29 --lib $JAR --output $O/dex $(find $O/classes -name '*.class')
cp $O/base.apk $O/unsigned.apk; (cd $O/dex && zip -q ../unsigned.apk classes.dex)
$BT/zipalign -f -p 4 $O/unsigned.apk $O/aligned.apk
[ -f noteit.keystore ] || keytool -genkeypair -keystore noteit.keystore -alias noteit -keyalg RSA -keysize 2048 -validity 36500 -storepass noteit1234 -keypass noteit1234 -dname "CN=NoteIt, O=NoteIt, C=KR"
$BT/apksigner sign --ks noteit.keystore --ks-pass pass:noteit1234 --key-pass pass:noteit1234 --out NoteIt.apk $O/aligned.apk
$BT/apksigner verify NoteIt.apk && echo "완료: $(pwd)/NoteIt.apk"
