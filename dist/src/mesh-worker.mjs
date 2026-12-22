/*!
 * Trislate, plain JavaScript importer for STEP, VRML, IGES solids and ASCII BREP assemblies
 * Copyright (C) 2026 André Fiedler / SunboX
 * SPDX-License-Identifier: GPL-3.0-or-later AND MIT
 * See LICENSES/GPL-3.0-or-later.txt for the project license.
 *
 * Circular and exponential approximation coefficients
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
 * Developed at SunSoft, a Sun Microsystems, Inc. business.
 * Permission to use, copy, modify, and distribute this software is freely granted,
 * provided that this notice is preserved.
 *
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
 * Developed at SunPro, a Sun Microsystems, Inc. business.
 * Permission to use, copy, modify, and distribute this software is freely granted,
 * provided that this notice is preserved.
 *
 * Copyright 2004 Sun Microsystems, Inc. All Rights Reserved.
 * Permission to use, copy, modify, and distribute this software is freely granted,
 * provided that this notice is preserved.
 *
 * Logarithm, power and exponential approximations
 * Copyright (c) 2018, Arm Limited.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import{a as u,b as p,c as g}from"./chunk.mjs";var s=globalThis.self??globalThis,l=null,a=!1;function d(t){let e=t.data??{};try{if(e.type==="mesh-job-groups"){if(!p(e.groups)||!e.groups.every(p))throw new Error("Invalid mesh job groups.");l=e.groups,a=e.reportProgress===!0,s.postMessage({type:"mesh-job-groups-ready"})}else if(e.type==="mesh-job-group"){let r=l?.[e.groupIndex];if(!u(e.groupIndex)||!r)throw new Error("Unknown mesh job group.");let n=r.map((o=>c(o,o.order,a)));s.postMessage({type:"mesh-job-group-result",groupIndex:e.groupIndex,results:n})}else if(e.type==="mesh-job"){let r=c(e.job,e.jobId,!0);s.postMessage({type:"result",jobId:e.jobId,result:r})}}catch(r){s.postMessage({type:"error",jobId:e.jobId,message:r instanceof Error?r.message:String(r)})}}function c(t,e,r){return g(t,r?{completeFace:(o=>s.postMessage({type:"progress",jobId:e,faceId:o?.id??null}))}:null)}s.addEventListener?.("message",d);
