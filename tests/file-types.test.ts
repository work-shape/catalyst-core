import { expect, it } from "vitest";
import { fileExtensionOfMediaType, mediaTypeOfFileName } from "@work-shape/catalyst-core";

it("names a file's type by its extension, and a type's usual extension, from one table", () => {
  expect(mediaTypeOfFileName("Reports/Q3 Offer.DOC")).toBe("application/msword");
  expect(mediaTypeOfFileName(".docx")).toBe(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
  expect(mediaTypeOfFileName("scan.tif")).toBe("image/tiff");
  expect(mediaTypeOfFileName("folder.d/README")).toBeUndefined();
  expect(mediaTypeOfFileName("archive.unknown")).toBeUndefined();
  expect(fileExtensionOfMediaType("image/jpeg")).toBe("jpg");
  expect(fileExtensionOfMediaType("text/xml; charset=utf-8")).toBe("xml");
  expect(fileExtensionOfMediaType("application/x-unknown")).toBeUndefined();
});
