# LAN Camera Attribution

The framed JPEG handshake and framing in `lan-camera.mjs` are adapted from
`ChamberImageThread` in [ha-bambulab](https://github.com/greghesp/ha-bambulab/blob/main/custom_components/bambu_lab/pybambu/bambu_client.py),
reviewed 2026-11-28. The model split follows the
[ha-bambulab camera entity documentation](https://docs.page/greghesp/ha-bambulab/entities#cameras).
The Node adapter adds on-demand capture, rejects the initial camera buffer and
verifies the printer certificate against the configured serial number.

For RTSPS, use an independently installed FFmpeg 8.1 or newer GnuTLS build
and a PEM file with the trusted printer CA. [RTSP TLS option forwarding](https://github.com/FFmpeg/FFmpeg/blob/n8.1/libavformat/rtsp.c)
and [GnuTLS host verification](https://github.com/FFmpeg/FFmpeg/blob/n8.1/libavformat/tls_gnutls.c)
are the basis for passing the printer serial number as the verification hostname.
RTSPS and printer certificates still require real-device acceptance. Stored images
and transport-level frame time are separate. The API timestamp identifies when
the local backend acquired a frame from the live connection.

## ha-bambulab MIT License

Copyright (c) 2023 ha-bambulab contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
