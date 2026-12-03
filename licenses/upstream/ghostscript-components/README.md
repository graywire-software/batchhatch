# Ghostscript component notices

These files are preserved from the official Ghostscript 9.56.0 source tree:
https://github.com/ArtifexSoftware/ghostpdl/tree/ghostpdl-9.56.0

The bundled `@jspawn/ghostscript-wasm` 0.0.2 engine reports Ghostscript 9.56.0.
The upstream third-party table (preserved one directory above) includes optional
components and is not an exact inventory of code linked into that WASM binary.

| Preserved file | Original source path |
| --- | --- |
| cups-LICENSE.txt | cups/LICENSE.txt |
| expat-COPYING.txt | expat/COPYING |
| freetype-LICENSE.txt | freetype/LICENSE.TXT |
| freetype-FTL.txt | freetype/docs/FTL.TXT |
| jbig2dec-LICENSE.txt | jbig2dec/LICENSE |
| jpeg-README.txt | jpeg/README |
| lcms2mt-COPYING.txt | lcms2mt/COPYING |
| libpng-LICENSE.txt | libpng/LICENSE |
| openjpeg-LICENSE.txt | openjpeg/LICENSE |
| tiff-COPYRIGHT.txt | tiff/COPYRIGHT |
| zlib-README.txt | zlib/README |

The main Ghostscript LICENSE covers its own source and font exceptions.
This software uses software from the Independent JPEG Group and the FreeType
Project. Their full notices are preserved here. See the repository README for
the release-source bundle still required before public binary distribution.
