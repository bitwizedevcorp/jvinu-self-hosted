"use client";
import {useState} from "react";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {StorageExplorer} from "../components/storage-explorer";
import dynamic from "next/dynamic";
import {api} from "../lib/remote";
import {keys} from "../lib/queries";
import {noteKey} from "../components/folder-header";
export default dynamic(async()=>Sample, {ssr:false});
function Sample() {
  const [fixture] = useState(()=>{
    Object.assign(api,{setItem:async()=>({}),jobs:async()=>[], table:async()=>({table:null}),note:async()=>({note:null,children:[]}),head:async()=>({}),stats:async()=>({}),disk:async()=>null,objects:async()=>({files:[],folders:[]})});
    const mode=typeof window==="undefined"?"":window.location.hash;
    const client = new QueryClient({defaultOptions:{queries:{retry:false, enabled:false, staleTime: Infinity}}});
    const home=mode==="#home";
    const list=(home?[["Photos","photos","garage"],["Documents","documents","garage"]]:[["Amazon S3","project-archive","s3"],["Cloudflare R2","images","r2"],["Backups","daily","s3"]])
      .map(([name,bucket,presetId],idx)=>({id:"mock"+idx, name, bucket,presetId,region:"eu-west-1",accessKeyHint:"",settings:{},managed:home,encrypted:idx===1,readOnly:idx===2,createdAt:""}));
    client.setQueryData(keys.connections,mode==="#empty"?[]:list);
    client.setQueryData(keys.items,[]);
    client.setQueryData(keys.shares,[]);
    for (const c of list){
      for (const prefix of ["","Documents/","Photos/","Reports/"]) {
        const files=["Invoice.pdf","Events.parquet","Catalog.csv","Notes.txt","Readings.json","Works.zip","Archive.pdf","Presentation.pptx"].map((name,i)=>({key:prefix+name,size:2394321*(i+1),lastModified:"2026-03-19",storageClass:null,etag:null}));
        client.setQueryData(keys.listing(c.id+"/"+c.bucket,prefix),{pages:[{folders:prefix?[]:["Documents/","Photos/","Reports/"],files}],pageParams:[undefined]});
        client.setQueryData(["lake-table",c.id,prefix],{table:null});
        client.setQueryData(noteKey(c.id,prefix),{note:null,children:[]});
      }
      client.setQueryData(keys.disk(c.id),{total:500000000,available:300000000,level:"ok",ratio:0.4});
    }
    return {client, home};
  });
  return <QueryClientProvider client={fixture.client}><StorageExplorer user={{name:"Alex Morgan",provider:"password",role:"admin"}} home={fixture.home} /></QueryClientProvider>
}
