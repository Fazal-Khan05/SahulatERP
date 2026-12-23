import "server-only";
import { Font, Image, StyleSheet, Text, View } from "@react-pdf/renderer";
import { pdfText } from "@/lib/pdf-text";
import type { LetterheadPictures, PictureBytes } from "./queries";
import { contactLines, letterheadFor, numberLines, paletteFor, type Letterhead } from "./rules";

// The top of every PDF the company sends out. LetterheadPdf goes first inside a <Page>; the
// printed pages draw the same with ./html.tsx.
//
// PDFs are drawn with the PDF's own built-in font, which has Latin letters only: put any text a
// person typed through pdfText() first. See docs/later/step-23.md.

// A word goes whole on the next line rather than being split with a hyphen; only one too long for
// a narrow column is cut.
Font.registerHyphenationCallback((word) => (word.length <= 18 ? [word] : (word.match(/.{1,9}/g) ?? [word])));

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", paddingBottom: 10, borderBottomWidth: 1.5 },
  logo: { height: 52, maxWidth: 130, objectFit: "contain" },
  picture: { height: 52, width: 52, objectFit: "contain" },
  name: { fontFamily: "Helvetica-Bold", lineHeight: 1.15 },
  small: { fontSize: 8, color: "#444", marginTop: 1.5 },
});

/** react-pdf draws PNG and JPEG pictures only; a WebP logo is left off the PDF. */
export function pictureSource(picture: PictureBytes | null) {
  if (picture?.contentType === "image/png") return { data: Buffer.from(picture.bytes), format: "png" as const };
  if (picture?.contentType === "image/jpeg") return { data: Buffer.from(picture.bytes), format: "jpg" as const };
  return null;
}

/** A long company name is set smaller, so it takes two lines at the most. */
const nameSize = (name: string, largest: number) => (name.length > 70 ? largest * 0.62 : name.length > 36 ? largest * 0.78 : largest);

export function LetterheadPdf({ letterhead, pictures, showProduct = false }: { letterhead: Letterhead; pictures: LetterheadPictures; showProduct?: boolean }) {
  const variant = letterheadFor(letterhead.template);
  const colours = paletteFor(letterhead.template, letterhead.accent);
  const centred = variant === "classic";
  const logo = pictureSource(pictures.logo);
  const picture = pictureSource(pictures.picture);
  const name = pdfText(letterhead.companyName);
  const contact = contactLines(letterhead).map((line) => pdfText(line, "")).filter(Boolean);
  const numbers = numberLines(letterhead).map((line) => pdfText(line, "")).filter(Boolean);
  const right = picture !== null || numbers.length > 0 || showProduct;
  return (
    <View style={[styles.row, { borderBottomColor: colours.ink }]}>
      {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF picture has no alt text */}
      {logo ? <Image src={logo} style={[styles.logo, { marginRight: 14 }]} /> : null}
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, textAlign: centred ? "center" : "left" }}>
        <Text style={[styles.name, { fontSize: nameSize(name, centred ? 20 : 18), color: colours.ink }]}>{name}</Text>
        {contact.map((line, index) => (
          <Text key={index} style={styles.small}>
            {line}
          </Text>
        ))}
      </View>
      {right ? (
        <View style={{ alignItems: "flex-end", marginLeft: 14, maxWidth: 170 }}>
          {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF picture has no alt text */}
          {picture ? <Image src={picture} style={styles.picture} /> : null}
          {numbers.map((line) => (
            <Text key={line} style={[styles.small, { textAlign: "right" }]}>
              {line}
            </Text>
          ))}
          {showProduct ? <Text style={[styles.small, { color: "#777" }]}>{pdfText(letterhead.productName, "")}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}
