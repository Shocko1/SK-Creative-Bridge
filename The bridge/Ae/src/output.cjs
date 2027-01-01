'use strict';
const fs = require('fs'), path = require('path');

function within(base, target) {
    const relative = path.relative(base, target);
    return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function fileName(name, ext) {
    if (typeof name !== 'string' || name.length > 150 || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) ||
        path.extname(name).toLowerCase() !== ext || name.length <= ext.length ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name))
        throw Error('INVALID_OUTPUT_FILENAME');
    return name;
}

function guard(root, target) {
    if (typeof target !== 'string' || !path.isAbsolute(target) || /^[\\/]{2}[?.][\\/]/.test(target))
        throw Error('OUTPUT_MUST_BE_ABSOLUTE');
    const realRoot = fs.realpathSync(root);
    const scratch = path.join(realRoot, 'One time use things');
    const resolved = path.resolve(target);
    const check = candidate => {
        if ((within(root, candidate) && !within(path.join(root, 'One time use things'), candidate)) ||
            (within(realRoot, candidate) && !within(scratch, candidate)))
            throw Error('OUTPUT_IN_PROTECTED_TOOLBOX');
        if (within(path.join(root, 'One time use things'), resolved) && !within(scratch, candidate) &&
            !within(realRoot, candidate)) throw Error('OUTPUT_REPARSE_OUTSIDE_SCRATCH');
    };
    check(resolved);
    let ancestor = resolved;
    for (;;) {
        try {
            const realAncestor = fs.realpathSync(ancestor);
            check(path.resolve(realAncestor, path.relative(ancestor, resolved)));
            return resolved;
        } catch (e) {
            if (e.code !== 'ENOENT') throw e;
            // A dangling link is not a directory we can create beneath.
            try { fs.lstatSync(ancestor); throw Error('OUTPUT_LINK_TARGET_MISSING'); }
            catch (linkError) { if (linkError.code !== 'ENOENT') throw linkError; }
        }
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw Error('OUTPUT_PARENT_UNAVAILABLE');
        ancestor = parent;
    }
}

function prepareNewFile(root, target, ext) {
    const resolved = guard(root, target);
    fileName(path.basename(resolved), ext);
    fs.mkdirSync(path.dirname(resolved), { recursive:true });
    guard(root, resolved);
    if (fs.existsSync(resolved)) throw Error('OUTPUT_ALREADY_EXISTS');
    return resolved;
}

function authorPaths(p) {
    const outputDir = path.resolve(p.outputDir);
    const projectPath = path.join(outputDir, fileName(p.projectName === undefined ? 'motion.aep' : p.projectName, '.aep'));
    const previewPath = p.previewPath === undefined ? path.join(outputDir, 'preview.png') : p.previewPath;
    if (typeof previewPath !== 'string' || !path.isAbsolute(previewPath)) throw Error('OUTPUT_MUST_BE_ABSOLUTE');
    fileName(path.basename(previewPath), '.png');
    if (p.templateName !== undefined && (typeof p.templateName !== 'string' || !p.templateName.trim() || /[. ]$/.test(p.templateName))) throw Error('INVALID_TEMPLATE_NAME');
    const mogrt = p.exportMogrt ? path.join(outputDir, fileName((p.templateName || 'SK Authored Motion') + '.mogrt', '.mogrt')) : null;
    return { outputDir, projectPath, previewPath:path.resolve(previewPath), mogrt };
}

async function waitForPng(file,timeoutMs=15000,expected) {
    const endChunk = Buffer.from('0000000049454e44ae426082','hex');
    const lastBytes = Buffer.alloc(endChunk.length);
    const until = Date.now()+timeoutMs;
    do {
        let fd;
        try {
            fd=fs.openSync(file,'r');
            const size=fs.fstatSync(fd).size;
            if (size >= 20 && fs.readSync(fd,lastBytes,0,lastBytes.length,size-lastBytes.length) === lastBytes.length &&
                lastBytes.equals(endChunk)) {
                if (size>512*1024*1024) throw Error('PREVIEW_PNG_TOO_LARGE');
                const raw=fs.readFileSync(fd);
                if (raw.length!==size || size<45 || raw.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' ||
                    raw.subarray(12,16).toString()!=='IHDR') throw Error('INVALID_PREVIEW_PNG');
                const width=raw.readUInt32BE(16),height=raw.readUInt32BE(20);
                if (!width || !height || width*height>134217728) throw Error('INVALID_PREVIEW_DIMENSIONS');
                if (expected && (width!==expected.width || height!==expected.height))
                    throw Error('PREVIEW_DIMENSIONS_MISMATCH');
                const {PNG}=require('../../Pr/vendor/pngjs');
                try {
                    const pixels=PNG.sync.read(raw,{checkCRC:true});
                    if (pixels.width!==width || pixels.height!==height || pixels.data.length!==width*height*4) throw Error();
                } catch { throw Error('PREVIEW_DECODE_FAILED'); }
                return size;
            }
        } catch (error) {
            if (!['ENOENT','EBUSY','EPERM'].includes(error.code)) throw error;
        } finally { if (fd !== undefined) fs.closeSync(fd); }
        if (Date.now() >= until) break;
        await new Promise(resolve=>setTimeout(resolve,125));
    } while (true);
    throw Error('OUTPUT_PNG_INCOMPLETE');
}

function verifyMogrt(file) {
    const s=fs.lstatSync(file);
    if(!s.isFile()||s.size<22)throw Error('INVALID_MOGRT_ARCHIVE');
    const fd=fs.openSync(file,'r');
    try{
        const sig=Buffer.alloc(4),tail=Buffer.alloc(Math.min(65557,s.size));
        fs.readSync(fd,sig,0,4,0);
        fs.readSync(fd,tail,0,tail.length,s.size-tail.length);
        const end=tail.lastIndexOf(Buffer.from([80,75,5,6]));
        if(sig.readUInt32LE(0)!==0x04034b50||end<0||end+22>tail.length||end+22+tail.readUInt16LE(end+20)!==tail.length||
           tail.readUInt16LE(end+10)<1)throw Error('INVALID_MOGRT_ARCHIVE');
        const cd=tail.readUInt32LE(end+16),length=tail.readUInt32LE(end+12);
        if(cd+length!==s.size-tail.length+end||length>16*1024*1024)throw Error('INVALID_MOGRT_ARCHIVE');
        const data=Buffer.alloc(length);
        fs.readSync(fd,data,0,length,cd);
        if(!data.includes(Buffer.from('definition.json')))throw Error('MOGRT_DEFINITION_MISSING');
        return {size:s.size,entries:tail.readUInt16LE(end+10),definition:true};
    }finally{fs.closeSync(fd);}
}
module.exports = {verifyMogrt,within, fileName, guard, prepareNewFile, authorPaths, waitForPng};
