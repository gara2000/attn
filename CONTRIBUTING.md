# Contributing to sameboard

Thank you for wanting to help.
Three rules, then how to build and test.

## 1. Open an issue first

Before a pull request, open an issue saying what you want to change and why.
A short discussion first saves you work on a change that would not be merged.
Small fixes (a typo, a broken link) can go straight to a pull request.

## 2. Contributions come in under the MIT licence

sameboard is under the MIT licence ([LICENSE](LICENSE)).
By sending a contribution, you agree that it is published under that same licence.
There is no Contributor Licence Agreement (CLA) to sign.

## 3. Sign off every commit

Every commit of a pull request carries a line `Signed-off-by: Your Name <your@email>`, added by `git commit -s`.
By adding it, you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/): in short, that you wrote the change or otherwise have the right to submit it under the project's licence.
A check on pull requests fails when a commit lacks the line, and names the commit.
To sign off commits already made: `git rebase --signoff origin/main`, then push again with `--force-with-lease`.
To run the check yourself: `npm run check:signoff -- origin/main`.

## Building and testing

How to install, build and run sameboard is in [README.md](README.md) and [the guide](docs/guide/install.md).
The commands to build, test and check a change before review (`npm run verify`), and the conventions of the code, are in [CLAUDE.md](CLAUDE.md).
A pull request passes `npm run verify` and says how to demonstrate the change.
