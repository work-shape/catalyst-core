---
section: Fixed
---

- **Forms:** A form with unsaved changes asks "Leave without saving?" before its page is left, everywhere and not only in Build. Until now a Workflow's Settings, a step's Settings, a workspace's General settings, the own profile and a user's profile and sign-in methods in the administration lost what was typed without a word when the reader went to another page. The General settings of a workspace also no longer drop what is typed when the workspace is read again unchanged. These forms and the Build pages keep their state with one hook, `useSavedForm`, and every one asks the same question, which the shell shows once.
