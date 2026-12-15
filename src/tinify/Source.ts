import {IncomingMessage} from "http"
import {PassThrough, Readable} from "stream"

import tinify from "../tinify"
import {readFile, Callback} from "./compat"

import Client, {isReadable, releaseStream, onResponseFailure, RequestBody} from "./Client"
import Format from "./Format"
import Result from "./Result"
import ResultMeta from "./ResultMeta"

type FormatValues = (typeof Format)[keyof typeof Format];

export type SupportedImageTypes = Exclude<FormatValues, typeof Format.ANY>;

// The wildcard "*/*" returns the smallest of Tinify's supported image types.
export type WildcardOrSupportedImageTypes = SupportedImageTypes
  | typeof Format.ANY;

export type ConvertOptions = {
  type: WildcardOrSupportedImageTypes | SupportedImageTypes[];
}

export default class Source {
  /** @internal */
  private _url: Promise<string>

  /** @internal */
  private _commands: object

  /** @internal */
  constructor(url: Promise<string>, commands?: object) {
    this._url = url
    this._commands = commands || {}
  }

  /** @internal */
  /* Uploads to /shrink and resolves with the location of the result. */
  private static _upload(body: RequestBody, client: Client = tinify.client): Promise<string> {
    return client.request("post", "/shrink", body).then(res => res.headers.location!)
  }

  static fromFile(path: string): Source {
    return new tinify.Source(readFile(path).then(data => Source._upload(data)))
  }

  static fromBuffer(data: string | Uint8Array): Source {
    return new tinify.Source(Source._upload(data))
  }

  static fromStream(stream: Readable): Source {
    if (!isReadable(stream)) {
      throw new TypeError("fromStream expects a Node.js readable stream")
    }
    if (stream.destroyed) {
      throw new TypeError("fromStream received a stream that is already destroyed")
    }
    if (stream.readableEnded) {
      throw new TypeError("fromStream received a stream that has already ended")
    }
    if ((stream as any).readable === false) {
      throw new TypeError("fromStream expects a stream with its readable side enabled")
    }

    let client: Client
    try {
      client = tinify.client
    } catch (err) {
      /* No usable client (e.g. no key): release the input like a failed upload. */
      releaseStream(stream)
      throw err
    }

    return new tinify.Source(Source._upload(stream, client))
  }

  static fromUrl(url: string): Source {
    return new tinify.Source(Source._upload({source: {url}}))
  }

  preserve(options: string[]): Source
  preserve(...options: string[]): Source
  preserve(...options: any[]): Source {
    if (Array.isArray(options[0])) options = options[0]
    return new tinify.Source(this._url, Object.assign({preserve: options}, this._commands))
  }

  resize(options: object): Source {
    return new tinify.Source(this._url, Object.assign({resize: options}, this._commands))
  }

  store(options: object): ResultMeta {
    const commands = Object.assign({store: options}, this._commands)
    const response = this._url.then(url => {
      return tinify.client.request("post", url, commands)
    })

    return new tinify.ResultMeta(
      response.then(res => res.headers)
    )
  }

  result(): Result {
    const response = this._fetch((method, url, body) => tinify.client.request(method, url, body))

    return new tinify.Result(
      response.then(res => res.headers),
      response.then(res => res.body)
    )
  }

  toFile(path: string): Promise<void>
  toFile(path: string, callback: Callback): void
  toFile(path: string, callback?: Callback): Promise<void> | void {
    return this.result().toFile(path, callback!)
  }

  toStream(): Readable {
    const out = new PassThrough()
    let response: IncomingMessage | undefined

    /* If the consumer stops reading early, stop downloading too. */
    out.on("close", () => {
      if (response && !response.readableEnded) response.destroy()
    })

    this._fetch((method, url, body) => {
      /* Don't start a download (which may count as a compression) that
         nobody will read. */
      if (out.destroyed) return Promise.resolve(undefined)
      return tinify.client.requestStream(method, url, body, () => out.destroyed)
    }).then(res => {
      if (!res) return
      response = res
      if (out.destroyed) return res.destroy()

      onResponseFailure(res, err => out.destroy(err))
      res.pipe(out)
    }).catch((err: Error) => {
      out.destroy(err)
    })

    return out
  }

  /** @internal */
  /* Fetches the result: POST with commands when there are any, else GET. */
  private _fetch<T>(send: (method: string, url: string, body?: object) => Promise<T>): Promise<T> {
    const commands = this._commands
    return this._url.then(url => {
      if (Object.keys(commands).length > 0) {
        return send("post", url, commands)
      }
      return send("get", url)
    })
  }

  toBuffer(): Promise<Uint8Array>
  toBuffer(callback: Callback<Uint8Array>): void
  toBuffer(callback?: Callback<Uint8Array>): Promise<Uint8Array> | void {
    return this.result().toBuffer(callback!)
  }

  convert(options: ConvertOptions): Source {
      return new tinify.Source(
        this._url,
        Object.assign({ convert: options }, this._commands)
      )
  }

  transform(options: object): Source {
      return new tinify.Source(
        this._url,
        Object.assign({ transform: options }, this._commands)
       );
  }
}
