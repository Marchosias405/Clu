# Test Clu on an Android emulator

This branch runs the December 2, 2026 signed Clu Preview against the shared Preview backend. To recognize this build, open **Profile → Your points** and look for transaction history and the referral invite. [Verified Android build](https://expo.dev/accounts/marchosias405/projects/CampusClutch/builds/e86e35bc-9be2-42f4-b15c-bce18fbfa6e1) · [Preview deployment](https://github.com/Marchosias405/Clu/actions/runs/46999981426)

## Update an existing Windows clone

Run these commands inside your tester folder in PowerShell or Command Prompt. The launcher updates Clu on your existing virtual phone.

```bat
git lfs install
git -c http.sslBackend=schannel pull --ff-only
git lfs pull
.\Run-on-Windows.cmd
```

## First run on Windows

Use an Intel or AMD 64-bit PC with hardware virtualization enabled and [Git for Windows](https://git-scm.com/downloads/win) with Git LFS installed.

```bat
git lfs install
git clone -c http.sslBackend=schannel --depth 1 --single-branch --branch codex/friend-preview https://github.com/Marchosias405/Clu.git Clu-test
cd Clu-test
git lfs pull
.\Run-on-Windows.cmd
```

Leave the terminal open during setup. The launcher can reuse a running Android emulator or set up a virtual phone. First-time setup may download several GB of Android tools and prompt for SDK licenses. On later runs, open `Run-on-Windows.cmd` directly.

On **Mac or Linux**, start an Android Studio emulator and drag the [signed APK](https://expo.dev/artifacts/eas/ZdrvhFe9ssZ1t_j905cTHgDUeI2xR_eAaNqXkYnetIA.apk) onto it. Open **Clu** in the app drawer.

## Try the Preview

- Browse course reviews, add a course and find classmates. Try a campus request or direct message with a second tester.
- Open **Profile → Your points** and check the amounts and dates in your six-month transaction history.
- Share your invite with a new tester. After they sign up through it and verify their email, confirm your balance increases by 50 points once.

If something looks wrong, send Kazi the screen name, what you tapped and what happened. The [web pilot](https://clu--pilot.expo.app) uses the same Preview accounts.
