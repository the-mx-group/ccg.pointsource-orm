var _ = require('lodash'),
    async = require('async'),
    util = require('util'),
    JSONPath = require('jsonpath-plus'),
    fs = require('fs');

function updateDependencies(instance, next) {

    var pkg = instance.Model.getPackage();
    var deps = pkg['dependencies'];
    if (!deps) {
        return next();
    }
    async.each(deps, function (dep, callback) {
        var depModelName = dep.model;
        var depModel = instance.Model.getModel(depModelName);
        if (!depModel)
        {
            return callback(util.format('Dependency model: %s, not found', depModelName));
        }

        instance.toJson(function(err, instanceDoc){
            if (err){
                return callback(err);
            }

            var refs = dep.$refs;
            async.each(refs, function (ref, refCallback) {
                var modelName = ref.model;
                // Set up the keys into a query
                var query = {};
                _.forEach(ref.keys, function (target, source) {
                    query[target] = instance.getValue(source);
                });
                var refModel = instance.Model.getModel(modelName);
                if (refModel) {
                    refModel.findOne(query, function (err, results) {
                        if (err) {
                            return refCallback(err);
                        }
                        if (results.length === 0){
                            return callback(util.format('Record of type: %s, not found for query: %s', modelName, JSON.stringify(query)));
                        }
                        if (results.length > 1) {
                            return refCallback('Too many candidates');
                        }
                        if (results.length === 1) {
                            instanceDoc = _.extend({}, results[0], instanceDoc);
                        }
                        // Should we flag a missing record as bad?
                        refCallback();
                    });
                }

            }, function (err) {
                if (err){
                    return next(err);
                }
                var newDoc = {};
                _.forEach(depModel.attributes, function(att){

                    // For subdocument
                    if (att.attributes)
                    {
                        var parentPath = att.objectPath || att.fieldPath;
                        var path = [parentPath];
                        var subDoc = {};
                        _.forEach(att.attributes, function(child){
                            var childPath = child.objectPath || child.fieldPath;
                            path.push(childPath);
                            var result = JSONPath({json: instanceDoc, path: path.join('.')});
                            if (result && result.length === 1) {
                                subDoc[childPath] = result[0];
                            }
                            path.pop();
                        });
                        newDoc[parentPath] = subDoc;
                    }
                    // Mapped arrays
                    else if (att.elements)
                    {
                        var array = [];
                        var parentPath = att.objectPath || att.fieldPath;
                        var path = [];
                        _.forEach(att.elements, function(e, index){
                            var doc = {};
                            path.push(parentPath + '[' + index + ']');
                            _.forEach(e, function(child){
                                var childPath = child.objectPath || child.fieldPath;
                                path.push(childPath);
                                var result = JSONPath({json: instanceDoc, path: path.join('.')});
                                if (result && result.length === 1)
                                {
                                    doc[childPath] = result[0];
                                }
                                path.pop();
                            })
                            path.pop();
                            if (_.keys(doc).length > 0) {
                                array.push(doc);
                            }
                        })
                        if (att.reverse)
                        {
                            array.reverse();
                        }
                        newDoc[parentPath] = array;

                    }else{
                        var path = att.objectPath || att.fieldPath;
                        // Top level attribute
                        var result = JSONPath({json: instanceDoc, path: path});
                        if (result && result.length === 1)
                        {
                            newDoc[path] = result[0];
                        }
                    }

                });
                depModel.upsert(newDoc, callback);
            });

        });


    }, next);
}

module.exports = {
    updateDependencies: updateDependencies
}