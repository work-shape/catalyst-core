import { describe, expect, it } from "vitest";
import {
  folderAccessOf,
  folderAccessReach,
  withFolderAccess
} from "@work-shape/catalyst-chat-ui/build-area";

// What the Connection page writes when an admin changes the shared folders: only the one
// setting its type names. Everything else of the definition, the sign-in's settings first,
// goes back as it was read.

const offer = {
  setting: "fileAccess",
  maxFolders: 50,
  maxExcludes: 2000,
  wholeMember: "wholeAccount"
};
const config = (fileAccess?: unknown) => ({
  name: "files",
  authScheme: "oauth",
  settings: {
    oauth: { clientId: "app-key", scopes: ["files.read"] },
    ...(fileAccess === undefined ? {} : { fileAccess })
  },
  operations: [{ name: "list_folder" }]
});

describe("the shared folders of a Connection, as its page writes them", () => {
  it("changes the one setting and leaves the sign-in and the operations alone", () => {
    const before = config({ folders: ["id:a"], exclude: ["Archive/**"] });
    const form = folderAccessOf(before, offer);
    expect(form).toEqual({ whole: false, folders: ["id:a"], exclude: ["Archive/**"] });
    expect(
      withFolderAccess(before, offer, { ...form, folders: ["id:a", "id:b"], exclude: [] })
    ).toEqual(config({ folders: ["id:a", "id:b"] }));
  });

  it("reaches nothing without a folder: the setting goes, its patterns included", () => {
    const before = config({ folders: ["id:a"], exclude: ["Archive/**"] });
    const emptied = withFolderAccess(before, offer, {
      whole: false,
      folders: [],
      exclude: ["Archive/**"]
    });
    expect(emptied).toEqual(config());
    expect(folderAccessReach(folderAccessOf(emptied, offer))).toBe("none");
  });

  it("keeps the whole account while only patterns change, and drops it for chosen folders", () => {
    const whole = folderAccessOf(config({ wholeAccount: true }), offer);
    expect(folderAccessReach(whole)).toBe("whole");
    expect(
      withFolderAccess(config({ wholeAccount: true }), offer, { ...whole, exclude: ["**/*.key"] })
    ).toEqual(config({ wholeAccount: true, exclude: ["**/*.key"] }));
    expect(
      withFolderAccess(config({ wholeAccount: true }), offer, {
        whole: false,
        folders: ["id:a"],
        exclude: []
      })
    ).toEqual(config({ folders: ["id:a"] }));
  });
});
