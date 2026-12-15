"use strict"

if (!process.env.TINIFY_KEY) {
  console.log("Set the TINIFY_KEY environment variable.")
  process.exit(1)
}

const tinify = require("../lib")
const assert = require("chai").assert
const tmp = require("tmp")
const fs = require("fs")
const stream = require("stream")

describe("client integration", function() {
  this.timeout(60000)

  let optimized

  before(function() {
    tinify.key = process.env.TINIFY_KEY
    tinify.proxy = process.env.TINIFY_PROXY

    const unoptimizedPath = __dirname + "/examples/voormedia.png"
    optimized = tinify.fromFile(unoptimizedPath)
  })

  it("should compress from file", function() {
    const file = tmp.fileSync()
    return optimized.toFile(file.name).then(function() {
      const size = fs.statSync(file.name).size
      const contents = fs.readFileSync(file.name).toString("hex")

      assert.isAbove(size, 1000)
      assert.isBelow(size, 1500)

      /* width == 137 */
      assert.include(contents, Buffer.from([0, 0, 0, 0x89]).toString("hex"))
      assert.notInclude(contents, Buffer.from("Copyright Voormedia").toString("hex"))
    })
  })

  it("should compress from url", function() {
    const source = tinify.fromUrl("https://raw.githubusercontent.com/tinify/tinify-nodejs/master/test/examples/voormedia.png")
    const file = tmp.fileSync()
    return source.toFile(file.name).then(function() {
      const size = fs.statSync(file.name).size
      const contents = fs.readFileSync(file.name).toString("hex")

      assert.isAbove(size, 1000)
      assert.isBelow(size, 1500)

      /* width == 137 */
      assert.include(contents, Buffer.from([0, 0, 0, 0x89]).toString("hex"))
      assert.notInclude(contents, Buffer.from("Copyright Voormedia").toString("hex"))
    })
  })

  it("should compress from stream to stream", function() {
    const file = tmp.fileSync()
    const input = fs.createReadStream(__dirname + "/examples/voormedia.png")
    return new Promise(function(resolve, reject) {
      const output = tinify.fromStream(input).toStream()
      stream.pipeline(output, fs.createWriteStream(file.name), function(err) {
        if (err) reject(err); else resolve()
      })
    }).then(function() {
      const size = fs.statSync(file.name).size
      const contents = fs.readFileSync(file.name).toString("hex")

      assert.isAbove(size, 1000)
      assert.isBelow(size, 1500)

      /* width == 137 */
      assert.include(contents, Buffer.from([0, 0, 0, 0x89]).toString("hex"))
      assert.notInclude(contents, Buffer.from("Copyright Voormedia").toString("hex"))
    })
  })

  it("should reject stream that is not an image and release it", function() {
    /* Large enough that the API may answer before the upload has finished. */
    const chunks = []
    for (let i = 0; i < 128; i++) chunks.push(Buffer.alloc(16 * 1024, "not an image "))
    const input = stream.Readable.from(chunks)

    return tinify.fromStream(input).toBuffer().then(function() {
      assert.fail("should reject")
    }, function(err) {
      assert.instanceOf(err, tinify.ClientError)
      assert.isAbove(err.status, 399)
      assert.isBelow(err.status, 500)
      assert.isTrue(input.destroyed)
    })
  })

  it("should reject stream with invalid credentials and release it", function() {
    const input = fs.createReadStream(__dirname + "/examples/voormedia.png")
    tinify.key = "invalid"

    return tinify.fromStream(input).toBuffer().then(function() {
      tinify.key = process.env.TINIFY_KEY
      assert.fail("should reject")
    }, function(err) {
      tinify.key = process.env.TINIFY_KEY
      assert.instanceOf(err, tinify.AccountError)
      assert.equal(err.status, 401)
      assert.isTrue(input.destroyed)
    })
  })

  it("should reject when input stream closes before it ends", function() {
    const input = new stream.PassThrough()
    input.write(fs.readFileSync(__dirname + "/examples/voormedia.png").slice(0, 1024))
    setTimeout(function() { input.destroy() }, 50)

    return tinify.fromStream(input).toBuffer().then(function() {
      assert.fail("should reject")
    }, function(err) {
      assert.instanceOf(err, tinify.ClientError)
    })
  })

  it("should stop download when output stream is destroyed", function() {
    const output = optimized.toStream()
    return new Promise(function(resolve, reject) {
      output.on("error", reject)
      output.on("close", resolve)
      output.once("data", function() { output.destroy() })
    })
  })

  it("should resize", function() {
    const file = tmp.fileSync()
    return optimized.resize({method: "fit", width: 50, height: 20}).toFile(file.name).then(function() {
      const size = fs.statSync(file.name).size
      const contents = fs.readFileSync(file.name).toString("hex")

      assert.isAbove(size, 500)
      assert.isBelow(size, 1000)

      /* width == 50 */
      assert.include(contents, Buffer.from([0, 0, 0, 0x32]).toString("hex"))
      assert.notInclude(contents, Buffer.from("Copyright Voormedia").toString("hex"))
    })
  })

  it("should preserve metadata", function() {
    const file = tmp.fileSync()
    return optimized.preserve("copyright", "creation").toFile(file.name).then(function() {
      const size = fs.statSync(file.name).size
      const contents = fs.readFileSync(file.name).toString("hex")

      assert.isAbove(size, 1000)
      assert.isBelow(size, 2000)

      /* width == 137 */
      assert.include(contents, Buffer.from([0, 0, 0, 0x89]).toString("hex"))
      assert.include(contents, Buffer.from("Copyright Voormedia").toString("hex"))
    })
  })

  it("should transcode", function () {
    const file = tmp.fileSync();

    return optimized
      .convert({type:["image/webp", "image/jpg"]})
      .toFile(file.name)
      .then(function () {
        const contents = fs.readFileSync(file.name).toString("hex")
        assert.include(contents, Buffer.from("WEBP").toString("hex"))
      })
  })

  describe("stream to stream", function() {
    function collect(source) {
      const chunks = []
      const output = source.toStream()
      return new Promise(function(resolve, reject) {
        output.on("data", function(chunk) { chunks.push(chunk) })
        output.on("end", function() { resolve(Buffer.concat(chunks)) })
        output.on("error", reject)
      })
    }

    let streamed

    before(function() {
      streamed = tinify.fromStream(fs.createReadStream(__dirname + "/examples/voormedia.png"))
    })

    function fromStream() {
      return streamed
    }

    it("should resize", function() {
      return collect(fromStream().resize({method: "fit", width: 50, height: 20})).then(function(data) {
        const contents = data.toString("hex")

        assert.isAbove(data.length, 500)
        assert.isBelow(data.length, 1000)

        /* width == 50 */
        assert.include(contents, Buffer.from([0, 0, 0, 0x32]).toString("hex"))
      })
    })

    it("should preserve metadata", function() {
      return collect(fromStream().preserve("copyright", "creation")).then(function(data) {
        const contents = data.toString("hex")

        assert.isAbove(data.length, 1000)
        assert.isBelow(data.length, 2000)

        /* width == 137 */
        assert.include(contents, Buffer.from([0, 0, 0, 0x89]).toString("hex"))
        assert.include(contents, Buffer.from("Copyright Voormedia").toString("hex"))
      })
    })

    it("should transcode", function() {
      return collect(fromStream().convert({type: ["image/webp", "image/jpg"]})).then(function(data) {
        assert.include(data.toString("hex"), Buffer.from("WEBP").toString("hex"))
      })
    })

    it("should transcode with background", function() {
      const source = fromStream().convert({type: "image/jpeg"}).transform({background: "#ffffff"})
      return collect(source).then(function(data) {
        /* JPEG magic bytes. */
        assert.equal(data.slice(0, 3).toString("hex"), "ffd8ff")
      })
    })

    it("should resize, transcode and preserve metadata together", function() {
      const source = fromStream()
        .resize({method: "fit", width: 50, height: 20})
        .convert({type: "image/webp"})
        .preserve("copyright")
      return collect(source).then(function(data) {
        assert.include(data.toString("hex"), Buffer.from("WEBP").toString("hex"))
        assert.isAbove(data.length, 100)
      })
    })

    it("should emit api error for invalid commands", function() {
      return collect(fromStream().convert({type: "image/jpeg"})).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.equal(err.status, 400)
      })
    })
  })

  it("should return extension", function () {

    return optimized
      .convert({type:["image/webp"]})
      .result()
      .extension()
      .then(function (data) {
        assert.equal(data,"webp")
      })
  })

  it("should return error for missing background", function () {

    return optimized
      .convert({type:["image/jpeg"]})
      .toFile()
      .catch(function (err) {
        assert.equal(err.status,400)
      })
  })

})
