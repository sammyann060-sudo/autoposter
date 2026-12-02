const crypto=require('node:crypto');
const {S3Client,PutObjectCommand}=require('@aws-sdk/client-s3');
const {getSignedUrl}=require('@aws-sdk/s3-request-presigner');

const types=new Set(['image/jpeg','image/png','image/webp','image/gif','video/mp4','video/quicktime','video/webm']);
function register(app){
  app.post('/api/media/presign',async(req,res,next)=>{
    try{
      const {content_type,size}=req.body||{};
      if(!types.has(content_type)||!Number.isInteger(size)||size<1||size>20*1024*1024)return res.status(400).json({error:'Allowed media: JPG, PNG, WebP, GIF, MP4, MOV, or WebM up to 20 MB.'});
      const {S3_BUCKET, S3_REGION, S3_PUBLIC_BASE_URL}=process.env;
      if(!S3_BUCKET||!S3_REGION||!S3_PUBLIC_BASE_URL)return res.status(503).json({error:'Media storage is not configured. Set S3_BUCKET, S3_REGION, and S3_PUBLIC_BASE_URL.'});
      const client=new S3Client({region:S3_REGION,endpoint:process.env.S3_ENDPOINT||undefined,forcePathStyle:Boolean(process.env.S3_ENDPOINT),credentials:process.env.S3_ACCESS_KEY_ID?{accessKeyId:process.env.S3_ACCESS_KEY_ID,secretAccessKey:process.env.S3_SECRET_ACCESS_KEY}:undefined});
      const ext=content_type.split('/')[1].replace('jpeg','jpg').replace('quicktime','mov');
      const key=`${req.user.id}/${crypto.randomUUID()}.${ext}`;
      const command=new PutObjectCommand({Bucket:S3_BUCKET,Key:key,ContentType:content_type,ContentLength:size});
      const upload_url=await getSignedUrl(client,command,{expiresIn:300});
      res.status(201).json({upload_url,public_url:`${S3_PUBLIC_BASE_URL.replace(/\/$/,'')}/${key}`,key,expires_in:300});
    }catch(e){next(e);}
  });
}
module.exports={register};
