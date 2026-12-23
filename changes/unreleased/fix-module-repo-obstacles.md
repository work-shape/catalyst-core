---
section: Fixed
---

- **Local runs without a model:** The `deterministic` provider answers an agent step of a Workflow with fixed values that fit the step's `outputSchema`. Such a step no longer ends with `output_invalid`, so a Workflow with one runs to its end locally and in CI. A field of type `dataset` still needs a real model.
- **CLI:** `catalyst workflow push`, `pull` and `status` work without `--workspace` for a Workflow of the whole instance, as `workflow put` does. A pulled folder goes back to where it came from. An App still needs its workspace. An empty `--workspace` is refused.
- **Business modules:** A function that works over a whole workspace, such as a list or a count, says `wholeWorkspace: true` in `moduleCall`. Before, it had to claim `creates: true`, which still works.
- **Docs:** the guide for a module in its own repository has a recipe for the module's own tables and migrations and says which release it describes. The menu path to rights is **Settings > All workspaces > Access** on every page, and in the message of a refused Connection call.
