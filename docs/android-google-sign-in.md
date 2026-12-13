# Android Google sign-in setup

The Android Google button uses native Google sign-in, then exchanges its ID
token with the existing Firebase JavaScript Auth session.

1. In Firebase Console, add an Android app with package name `ng.nineja.roam`.
2. Register the SHA-1 signing certificate for the build you will install.
   For a local debug build, get it with:

   ```powershell
   keytool -list -v -alias androiddebugkey -keystore "$env:USERPROFILE\.android\debug.keystore" -storepass android
   ```

3. In Firebase Authentication, enable the Google sign-in provider.
4. Download the Android `google-services.json` and place it at
   `android/app/google-services.json`. Do not commit this file.
5. Sync and build the app:

   ```powershell
   npm run cap:sync
   npm run android:apk
   ```

For Play Store builds, also register the Play App Signing certificate
fingerprints in Firebase and download the updated Android config.
