import tinify from ".."
import * as fs from "fs"
import {Readable} from "stream"

tinify.key = "YOUR_API_KEY"
tinify.proxy = "http://user:pass@192.168.0.1:8080"

async function run() {
  try {
    await tinify.validate()

    await tinify.fromFile("/foo/bar").toFile("/foo/bar")
    await tinify.fromBuffer(Buffer.from("foobar")).toBuffer()
    await tinify.fromUrl("https://tinypng.com/images/panda-happy.png").toBuffer()

    await tinify.fromFile("/foo/bar").convert({ type: ["image/webp", "image/png", "image/jpg"] })
    await tinify.fromFile("/foo/bar").convert({ type: "image/webp" })
    await tinify.fromFile("/foo/bar").convert({ type: "image/png" })
    await tinify.fromFile("/foo/bar").convert({ type: "image/jpg" })
    await tinify.fromFile("/foo/bar").convert({ type: "image/jxl" })
    await tinify.fromFile("/foo/bar").convert({ type: "image/avif" })
    await tinify.fromFile("/foo/bar").convert({ type: "*/*" })

    // The Format constants are accepted everywhere a literal is.
    await tinify.fromFile("/foo/bar").convert({ type: tinify.Format.JXL })
    await tinify.fromFile("/foo/bar").convert({ type: tinify.Format.ANY })
    await tinify.fromFile("/foo/bar").convert({
      type: [tinify.Format.JXL, tinify.Format.WEBP],
    })

    // SupportedImageTypes is derived from Format; these assert the derived
    // union is no wider than the literal list it replaced.
    // @ts-expect-error an unknown media type is not assignable
    await tinify.fromFile("/foo/bar").convert({ type: "image/bogus" })
    // @ts-expect-error the "*/*" wildcard is not valid inside the array form
    await tinify.fromFile("/foo/bar").convert({ type: ["*/*"] })

    await tinify.fromBuffer("foo")
      .resize({method: "fit", width: 150, height: 100})
      .preserve("copyright", "creation")
      .preserve(["copyright", "creation"])
      .store({service: "s3", aws_access_key_id: "X", aws_secret_access_key: "X", path: "X"})

    const out: Readable = tinify.fromStream(fs.createReadStream("/foo/bar"))
      .resize({method: "fit", width: 150})
      .toStream()
    out.pipe(fs.createWriteStream("/foo/baz"))
    tinify.Source.fromStream(fs.createReadStream("/foo/bar")).toStream()
  } catch (err) {
    if (err instanceof tinify.AccountError) {
      console.log("The error message is: " + err.message)
    } else if (err instanceof tinify.ClientError) {
    } else if (err instanceof tinify.ServerError) {
    } else if (err instanceof tinify.ConnectionError) {
    } else {
    }
  }

  console.log(tinify.compressionCount)
}
